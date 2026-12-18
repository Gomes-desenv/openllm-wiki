#include <napi.h>
#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <winternl.h>
#include <sstream>
#else
#include <cerrno>
#include <dirent.h>
#include <fcntl.h>
#if defined(__APPLE__)
#include <stdio.h>
#endif
#if defined(__linux__)
#include <linux/fs.h>
#include <sys/syscall.h>
#endif
#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>
#endif

namespace {

constexpr std::size_t kMaxFileSize = 256U * 1024U * 1024U;

std::vector<std::string> SplitRelativePath(const std::string& relative) {
  if (relative.empty() || relative[0] == '/'
#ifdef _WIN32
      || relative[0] == '\\'
#endif
  ) {
    throw std::runtime_error("Caminho relativo inválido.");
  }
  std::vector<std::string> segments;
  std::string segment;
  for (const char ch : relative) {
    if (ch == '/'
#ifdef _WIN32
        || ch == '\\'
#endif
    ) {
      if (segment.empty() || segment == "." || segment == "..") {
        throw std::runtime_error("Componente de caminho inválido.");
      }
      segments.push_back(segment);
      segment.clear();
      continue;
    }
    if (ch == '\0'
#ifdef _WIN32
        || ch == ':'
#endif
    ) {
      throw std::runtime_error("Caractere inválido no caminho.");
    }
    segment.push_back(ch);
  }
  if (segment.empty() || segment == "." || segment == "..") {
    throw std::runtime_error("Componente de caminho inválido.");
  }
  segments.push_back(segment);
  return segments;
}

std::vector<std::string> SplitDirectoryPath(const std::string& relative) {
  return relative.empty() ? std::vector<std::string>() : SplitRelativePath(relative);
}

std::string GetString(const Napi::Value& value, const char* label) {
  if (!value.IsString()) throw std::runtime_error(std::string(label) + " precisa ser texto.");
  return value.As<Napi::String>().Utf8Value();
}

#ifdef _WIN32

#ifndef OBJ_DONT_REPARSE
#define OBJ_DONT_REPARSE 0x00001000L
#endif
#ifndef FILE_OPEN_REPARSE_POINT
#define FILE_OPEN_REPARSE_POINT 0x00200000
#endif

using NtCreateFileFn = NTSTATUS(NTAPI*)(PHANDLE, ACCESS_MASK, POBJECT_ATTRIBUTES,
    PIO_STATUS_BLOCK, PLARGE_INTEGER, ULONG, ULONG, ULONG, ULONG, PVOID, ULONG);
using NtSetInformationFileFn = NTSTATUS(NTAPI*)(HANDLE, PIO_STATUS_BLOCK, PVOID,
    ULONG, FILE_INFORMATION_CLASS);
constexpr FILE_INFORMATION_CLASS kFileRenameInformation =
    static_cast<FILE_INFORMATION_CLASS>(10);
struct RelativeFileRenameInformation {
  BOOLEAN ReplaceIfExists;
  HANDLE RootDirectory;
  ULONG FileNameLength;
  WCHAR FileName[1];
};

class WinHandles {
 public:
  ~WinHandles() {
    for (HANDLE handle : handles_) {
      if (handle != INVALID_HANDLE_VALUE) CloseHandle(handle);
    }
  }
  HANDLE Keep(HANDLE handle) {
    if (handle == INVALID_HANDLE_VALUE || handle == nullptr) return handle;
    handles_.push_back(handle);
    return handle;
  }
 private:
  std::vector<HANDLE> handles_;
};

std::wstring ToWide(const std::string& text) {
  if (text.empty()) return std::wstring();
  const int count = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS,
      text.data(), static_cast<int>(text.size()), nullptr, 0);
  if (count <= 0) throw std::runtime_error("Caminho UTF-8 inválido.");
  std::wstring result(static_cast<std::size_t>(count), L'\0');
  if (MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, text.data(),
      static_cast<int>(text.size()), result.data(), count) != count) {
    throw std::runtime_error("Não foi possível converter o caminho.");
  }
  return result;
}

std::string FromWide(const wchar_t* text, int length) {
  const int count = WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS,
      text, length, nullptr, 0, nullptr, nullptr);
  if (count <= 0) throw std::runtime_error("Nome de arquivo UTF-16 inválido.");
  std::string result(static_cast<std::size_t>(count), '\0');
  if (WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, text, length,
      result.data(), count, nullptr, nullptr) != count) {
    throw std::runtime_error("Não foi possível converter o nome do arquivo.");
  }
  return result;
}

std::string WinError(const char* operation) {
  return std::string(operation) + " falhou (Windows " +
      std::to_string(GetLastError()) + ").";
}

NtCreateFileFn NtCreateFileProc() {
  static auto function = reinterpret_cast<NtCreateFileFn>(
      GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "NtCreateFile"));
  if (!function) throw std::runtime_error("NtCreateFile não está disponível.");
  return function;
}

NtSetInformationFileFn NtSetInformationFileProc() {
  static auto function = reinterpret_cast<NtSetInformationFileFn>(
      GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "NtSetInformationFile"));
  if (!function) throw std::runtime_error("NtSetInformationFile não está disponível.");
  return function;
}

HANDLE OpenRoot(WinHandles& handles, const std::string& root) {
  const std::wstring wide = ToWide(root);
  HANDLE handle = CreateFileW(wide.c_str(), FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES |
      FILE_ADD_FILE | FILE_ADD_SUBDIRECTORY | DELETE | SYNCHRONIZE,
      FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING,
      FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
  if (handle == INVALID_HANDLE_VALUE) throw std::runtime_error(WinError("Abrir raiz"));
  handles.Keep(handle);
  FILE_ATTRIBUTE_TAG_INFO tag{};
  if (!GetFileInformationByHandleEx(handle, FileAttributeTagInfo, &tag, sizeof(tag)) ||
      (tag.FileAttributes & FILE_ATTRIBUTE_DIRECTORY) == 0 ||
      (tag.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0) {
    throw std::runtime_error("A raiz precisa ser um diretório real, sem reparse point.");
  }
  return handle;
}

HANDLE OpenDirectoryAt(WinHandles& handles, HANDLE parent, const std::string& name,
    bool createMissing) {
  const std::wstring wide = ToWide(name);
  if (wide.size() > 32767) throw std::runtime_error("Componente de caminho muito longo.");
  UNICODE_STRING unicode{};
  unicode.Buffer = const_cast<PWSTR>(wide.c_str());
  unicode.Length = static_cast<USHORT>(wide.size() * sizeof(wchar_t));
  unicode.MaximumLength = unicode.Length;
  OBJECT_ATTRIBUTES attributes{};
  attributes.Length = sizeof(attributes);
  attributes.RootDirectory = parent;
  attributes.ObjectName = &unicode;
  attributes.Attributes = OBJ_CASE_INSENSITIVE | OBJ_DONT_REPARSE;
  IO_STATUS_BLOCK io{};
  HANDLE child = INVALID_HANDLE_VALUE;
  auto create = NtCreateFileProc();
  NTSTATUS status = create(&child, FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES |
      FILE_ADD_FILE | FILE_ADD_SUBDIRECTORY | DELETE | SYNCHRONIZE,
      &attributes, &io, nullptr, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_READ | FILE_SHARE_WRITE,
      FILE_OPEN, FILE_DIRECTORY_FILE | FILE_OPEN_REPARSE_POINT |
          FILE_SYNCHRONOUS_IO_NONALERT, nullptr, 0);
  if (status < 0 && createMissing) {
    status = create(&child, FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES |
        FILE_ADD_FILE | FILE_ADD_SUBDIRECTORY | DELETE | SYNCHRONIZE,
        &attributes, &io, nullptr, FILE_ATTRIBUTE_DIRECTORY, FILE_SHARE_READ | FILE_SHARE_WRITE,
        FILE_CREATE, FILE_DIRECTORY_FILE | FILE_OPEN_REPARSE_POINT |
            FILE_SYNCHRONOUS_IO_NONALERT, nullptr, 0);
    if (status < 0) {
      status = create(&child, FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES |
          FILE_ADD_FILE | FILE_ADD_SUBDIRECTORY | DELETE | SYNCHRONIZE,
          &attributes, &io, nullptr, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_READ | FILE_SHARE_WRITE,
          FILE_OPEN, FILE_DIRECTORY_FILE | FILE_OPEN_REPARSE_POINT |
              FILE_SYNCHRONOUS_IO_NONALERT, nullptr, 0);
    }
  }
  if (status < 0) {
    std::ostringstream message;
    message << "Abrir componente de diretório falhou (NTSTATUS 0x"
            << std::hex << static_cast<unsigned long>(status) << ").";
    throw std::runtime_error(message.str());
  }
  handles.Keep(child);
  FILE_ATTRIBUTE_TAG_INFO tag{};
  if (!GetFileInformationByHandleEx(child, FileAttributeTagInfo, &tag, sizeof(tag)) ||
      (tag.FileAttributes & FILE_ATTRIBUTE_DIRECTORY) == 0 ||
      (tag.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0) {
    throw std::runtime_error("Componente de diretório é reparse point ou não é diretório.");
  }
  return child;
}

HANDLE OpenParent(WinHandles& handles, const std::string& root,
    const std::vector<std::string>& segments, bool createMissing) {
  HANDLE current = OpenRoot(handles, root);
  for (std::size_t i = 0; i + 1 < segments.size(); ++i) {
    current = OpenDirectoryAt(handles, current, segments[i], createMissing);
  }
  return current;
}

HANDLE OpenFileAt(WinHandles& handles, HANDLE parent, const std::string& name,
    ACCESS_MASK access, ULONG disposition, bool allowDirectory = false,
    bool allowReparse = false) {
  const std::wstring wide = ToWide(name);
  UNICODE_STRING unicode{};
  unicode.Buffer = const_cast<PWSTR>(wide.c_str());
  unicode.Length = static_cast<USHORT>(wide.size() * sizeof(wchar_t));
  unicode.MaximumLength = unicode.Length;
  OBJECT_ATTRIBUTES attributes{};
  attributes.Length = sizeof(attributes);
  attributes.RootDirectory = parent;
  attributes.ObjectName = &unicode;
  attributes.Attributes = OBJ_CASE_INSENSITIVE | (allowReparse ? 0 : OBJ_DONT_REPARSE);
  IO_STATUS_BLOCK io{};
  HANDLE file = INVALID_HANDLE_VALUE;
  const NTSTATUS status = NtCreateFileProc()(&file, access | SYNCHRONIZE,
      &attributes, &io, nullptr, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_READ,
      disposition, (allowDirectory ? 0 : FILE_NON_DIRECTORY_FILE) |
          FILE_OPEN_REPARSE_POINT | FILE_SYNCHRONOUS_IO_NONALERT, nullptr, 0);
  if (status < 0) {
    std::ostringstream message;
    message << "Abrir arquivo relativo ao diretório falhou (NTSTATUS 0x"
            << std::hex << static_cast<unsigned long>(status) << ").";
    throw std::runtime_error(message.str());
  }
  return handles.Keep(file);
}

void RenameHandleAt(HANDLE file, HANDLE parent, const std::string& name, bool replace) {
  const std::wstring wide = ToWide(name);
  const std::size_t fileNameLength = wide.size() * sizeof(wchar_t);
  const std::size_t size = offsetof(RelativeFileRenameInformation, FileName) + fileNameLength;
  std::vector<std::uint8_t> storage(size);
  auto* info = reinterpret_cast<RelativeFileRenameInformation*>(storage.data());
  info->ReplaceIfExists = replace ? TRUE : FALSE;
  info->RootDirectory = parent;
  info->FileNameLength = static_cast<ULONG>(fileNameLength);
  std::memcpy(info->FileName, wide.data(), fileNameLength);
  IO_STATUS_BLOCK io{};
  const NTSTATUS status = NtSetInformationFileProc()(
      file, &io, info, static_cast<ULONG>(storage.size()), kFileRenameInformation);
  if (status < 0) {
    std::ostringstream message;
    message << "Renomear arquivo relativo ao diretório falhou (NTSTATUS 0x"
            << std::hex << static_cast<unsigned long>(status) << ").";
    throw std::runtime_error(message.str());
  }
}

void VerifyRegularFile(HANDLE file) {
  FILE_ATTRIBUTE_TAG_INFO tag{};
  FILE_STANDARD_INFO standard{};
  if (!GetFileInformationByHandleEx(file, FileAttributeTagInfo, &tag, sizeof(tag)) ||
      !GetFileInformationByHandleEx(file, FileStandardInfo, &standard, sizeof(standard)) ||
      (tag.FileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) != 0 ||
      standard.NumberOfLinks != 1) {
    throw std::runtime_error("Arquivo não regular, com link ou identidade não verificável.");
  }
}

bool WriteFileAt(Napi::Env env, const std::string& root,
    const std::vector<std::string>& segments, const std::string& temporaryName,
    const std::uint8_t* data, std::size_t size, bool exclusive, Napi::Function* hook) {
  WinHandles handles;
  HANDLE parent = OpenParent(handles, root, segments, true);
  HANDLE file = OpenFileAt(handles, parent, temporaryName,
      GENERIC_WRITE | FILE_READ_ATTRIBUTES | DELETE, FILE_CREATE);
  VerifyRegularFile(file);
  std::size_t offset = 0;
  while (offset < size) {
    const DWORD chunk = static_cast<DWORD>(std::min<std::size_t>(
        size - offset, static_cast<std::size_t>(0x7ffff000)));
    DWORD written = 0;
    if (!WriteFile(file, data + offset, chunk, &written, nullptr) || written == 0) {
      throw std::runtime_error(WinError("Gravar arquivo"));
    }
    offset += written;
  }
  if (!FlushFileBuffers(file)) throw std::runtime_error(WinError("Sincronizar arquivo"));
  if (hook != nullptr) {
    (void)hook->Call({});
    if (env.IsExceptionPending()) {
      FILE_DISPOSITION_INFO disposition{TRUE};
      SetFileInformationByHandle(file, FileDispositionInfo, &disposition, sizeof(disposition));
      return false;
    }
  }

  try {
    RenameHandleAt(file, parent, segments.back(), !exclusive);
  } catch (...) {
    FILE_DISPOSITION_INFO disposition{TRUE};
    SetFileInformationByHandle(file, FileDispositionInfo, &disposition, sizeof(disposition));
    throw;
  }
  return true;
}

Napi::Buffer<std::uint8_t> ReadFileAt(Napi::Env env, const std::string& root,
    const std::vector<std::string>& segments) {
  WinHandles handles;
  HANDLE parent = OpenParent(handles, root, segments, false);
  HANDLE file = OpenFileAt(handles, parent, segments.back(),
      GENERIC_READ | FILE_READ_ATTRIBUTES, FILE_OPEN);
  VerifyRegularFile(file);
  LARGE_INTEGER size{};
  if (!GetFileSizeEx(file, &size) || size.QuadPart < 0 ||
      static_cast<unsigned long long>(size.QuadPart) > kMaxFileSize) {
    throw std::runtime_error("Arquivo excede o limite de leitura segura.");
  }
  std::vector<std::uint8_t> data(static_cast<std::size_t>(size.QuadPart));
  std::size_t offset = 0;
  while (offset < data.size()) {
    const DWORD chunk = static_cast<DWORD>(std::min<std::size_t>(
        data.size() - offset, static_cast<std::size_t>(0x7ffff000)));
    DWORD read = 0;
    if (!ReadFile(file, data.data() + offset, chunk, &read, nullptr) || read == 0) {
      throw std::runtime_error(WinError("Ler arquivo"));
    }
    offset += read;
  }
  return Napi::Buffer<std::uint8_t>::Copy(env, data.data(), data.size());
}

void RenameAt(const std::string& root, const std::vector<std::string>& from,
    const std::vector<std::string>& to, bool replace) {
  WinHandles handles;
  HANDLE sourceParent = OpenParent(handles, root, from, false);
  HANDLE targetParent = OpenParent(handles, root, to, false);
  HANDLE source = OpenFileAt(handles, sourceParent, from.back(),
      DELETE | FILE_READ_ATTRIBUTES | FILE_WRITE_ATTRIBUTES, FILE_OPEN, true);
  FILE_ATTRIBUTE_TAG_INFO sourceTag{};
  FILE_STANDARD_INFO sourceStandard{};
  if (!GetFileInformationByHandleEx(source, FileAttributeTagInfo, &sourceTag, sizeof(sourceTag)) ||
      !GetFileInformationByHandleEx(source, FileStandardInfo, &sourceStandard, sizeof(sourceStandard)) ||
      (sourceTag.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0 ||
      ((sourceTag.FileAttributes & FILE_ATTRIBUTE_DIRECTORY) == 0 &&
       sourceStandard.NumberOfLinks != 1)) {
    throw std::runtime_error("Origem do rename é reparse point ou arquivo com hard link.");
  }
  RenameHandleAt(source, targetParent, to.back(), replace);
}

HANDLE OpenDirectoryPath(WinHandles& handles, const std::string& root,
    const std::vector<std::string>& segments) {
  HANDLE current = OpenRoot(handles, root);
  for (const auto& segment : segments) current = OpenDirectoryAt(handles, current, segment, false);
  return current;
}

void MakeDirectoryAt(const std::string& root, const std::vector<std::string>& segments,
    bool recursive) {
  WinHandles handles;
  HANDLE parent = OpenParent(handles, root, segments, recursive);
  const std::wstring wide = ToWide(segments.back());
  UNICODE_STRING unicode{};
  unicode.Buffer = const_cast<PWSTR>(wide.c_str());
  unicode.Length = static_cast<USHORT>(wide.size() * sizeof(wchar_t));
  unicode.MaximumLength = unicode.Length;
  OBJECT_ATTRIBUTES attributes{};
  attributes.Length = sizeof(attributes);
  attributes.RootDirectory = parent;
  attributes.ObjectName = &unicode;
  attributes.Attributes = OBJ_CASE_INSENSITIVE | OBJ_DONT_REPARSE;
  IO_STATUS_BLOCK io{};
  HANDLE created = INVALID_HANDLE_VALUE;
  NTSTATUS status = NtCreateFileProc()(&created,
      FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES | FILE_ADD_FILE |
          FILE_ADD_SUBDIRECTORY | DELETE | SYNCHRONIZE,
      &attributes, &io, nullptr, FILE_ATTRIBUTE_DIRECTORY,
      FILE_SHARE_READ | FILE_SHARE_WRITE, FILE_CREATE,
      FILE_DIRECTORY_FILE | FILE_OPEN_REPARSE_POINT |
          FILE_SYNCHRONOUS_IO_NONALERT, nullptr, 0);
  if (status >= 0) {
    handles.Keep(created);
    return;
  }
  if (recursive) {
    OpenDirectoryAt(handles, parent, segments.back(), false);
    return;
  }
  std::ostringstream message;
  message << "Criar diretório relativo falhou (NTSTATUS 0x"
          << std::hex << static_cast<unsigned long>(status) << ").";
  throw std::runtime_error(message.str());
}

std::string KindAt(const std::string& root, const std::vector<std::string>& segments) {
  WinHandles handles;
  HANDLE parent = OpenParent(handles, root, segments, false);
  HANDLE file = OpenFileAt(handles, parent, segments.back(),
      FILE_READ_ATTRIBUTES, FILE_OPEN, true, true);
  FILE_ATTRIBUTE_TAG_INFO tag{};
  FILE_STANDARD_INFO standard{};
  if (!GetFileInformationByHandleEx(file, FileAttributeTagInfo, &tag, sizeof(tag)) ||
      !GetFileInformationByHandleEx(file, FileStandardInfo, &standard, sizeof(standard))) {
    throw std::runtime_error(WinError("Verificar tipo de arquivo"));
  }
  if ((tag.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0) return "link";
  if ((tag.FileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0) return "directory";
  if ((tag.FileAttributes & FILE_ATTRIBUTE_DEVICE) != 0 || standard.NumberOfLinks == 0) {
    throw std::runtime_error("Tipo de arquivo não permitido.");
  }
  return "file";
}

std::vector<std::string> ListDirectoryAt(HANDLE directory) {
  std::vector<std::string> names;
  std::vector<std::uint8_t> buffer(64U * 1024U);
  FILE_INFO_BY_HANDLE_CLASS infoClass = FileIdBothDirectoryRestartInfo;
  while (true) {
    if (!GetFileInformationByHandleEx(directory, infoClass, buffer.data(),
        static_cast<DWORD>(buffer.size()))) {
      const DWORD error = GetLastError();
      if (error == ERROR_NO_MORE_FILES) break;
      SetLastError(error);
      throw std::runtime_error(WinError("Listar diretório por handle"));
    }
    auto* entry = reinterpret_cast<FILE_ID_BOTH_DIR_INFO*>(buffer.data());
    while (entry != nullptr) {
      const int length = static_cast<int>(entry->FileNameLength / sizeof(wchar_t));
      const std::wstring name(entry->FileName, entry->FileName + length);
      if (name != L"." && name != L"..") names.push_back(FromWide(name.data(), length));
      if (entry->NextEntryOffset == 0) break;
      entry = reinterpret_cast<FILE_ID_BOTH_DIR_INFO*>(
          reinterpret_cast<std::uint8_t*>(entry) + entry->NextEntryOffset);
    }
    infoClass = FileIdBothDirectoryInfo;
  }
  std::sort(names.begin(), names.end());
  return names;
}

void RemoveAt(const std::string& root, const std::vector<std::string>& segments) {
  WinHandles handles;
  HANDLE parent = OpenParent(handles, root, segments, false);
  HANDLE entry = OpenFileAt(handles, parent, segments.back(),
      DELETE | FILE_READ_ATTRIBUTES, FILE_OPEN, true, true);
  FILE_ATTRIBUTE_TAG_INFO tag{};
  if (!GetFileInformationByHandleEx(entry, FileAttributeTagInfo, &tag, sizeof(tag)) ||
      (tag.FileAttributes & FILE_ATTRIBUTE_DEVICE) != 0) {
    throw std::runtime_error(WinError("Verificar item antes de remover"));
  }
  FILE_DISPOSITION_INFO disposition{TRUE};
  if (!SetFileInformationByHandle(entry, FileDispositionInfo, &disposition, sizeof(disposition))) {
    throw std::runtime_error(WinError("Remover item por handle"));
  }
}

#else

std::string PosixError(const char* operation) {
  return std::string(operation) + " falhou: " + std::strerror(errno) + ".";
}

class PosixHandles {
 public:
  ~PosixHandles() {
    for (int fd : handles_) close(fd);
  }
  int Keep(int fd) {
    if (fd >= 0) handles_.push_back(fd);
    return fd;
  }
 private:
  std::vector<int> handles_;
};

int OpenRoot(PosixHandles& handles, const std::string& root) {
  const int fd = open(root.c_str(), O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW);
  if (fd < 0) throw std::runtime_error(PosixError("Abrir raiz"));
  handles.Keep(fd);
  return fd;
}

int OpenDirectoryAt(PosixHandles& handles, int parent, const std::string& name,
    bool createMissing) {
  int fd = openat(parent, name.c_str(), O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW);
  if (fd < 0 && errno == ENOENT && createMissing) {
    if (mkdirat(parent, name.c_str(), 0755) < 0 && errno != EEXIST) {
      throw std::runtime_error(PosixError("Criar diretório"));
    }
    fd = openat(parent, name.c_str(), O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW);
  }
  if (fd < 0) throw std::runtime_error(PosixError("Abrir diretório relativo"));
  handles.Keep(fd);
  return fd;
}

int OpenParent(PosixHandles& handles, const std::string& root,
    const std::vector<std::string>& segments, bool createMissing) {
  int current = OpenRoot(handles, root);
  for (std::size_t i = 0; i + 1 < segments.size(); ++i) {
    current = OpenDirectoryAt(handles, current, segments[i], createMissing);
  }
  return current;
}

int OpenFileAt(PosixHandles& handles, int parent, const std::string& name,
    int flags, mode_t mode) {
  int fd = openat(parent, name.c_str(), flags | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK, mode);
  if (fd < 0) throw std::runtime_error(PosixError("Abrir arquivo relativo ao diretório"));
  handles.Keep(fd);
  return fd;
}

void VerifyRegularFile(int fd) {
  struct stat info{};
  if (fstat(fd, &info) < 0 || !S_ISREG(info.st_mode) || info.st_nlink != 1) {
    throw std::runtime_error("Arquivo não regular, com link ou identidade não verificável.");
  }
}

bool WriteFileAt(Napi::Env env, const std::string& root,
    const std::vector<std::string>& segments, const std::string& temporaryName,
    const std::uint8_t* data, std::size_t size, bool exclusive, Napi::Function* hook) {
  PosixHandles handles;
  const int parent = OpenParent(handles, root, segments, true);
  const int file = OpenFileAt(handles, parent, temporaryName, O_WRONLY | O_CREAT | O_EXCL, 0666);
  VerifyRegularFile(file);
  std::size_t offset = 0;
  while (offset < size) {
    const ssize_t written = write(file, data + offset, size - offset);
    if (written < 0 && errno == EINTR) continue;
    if (written <= 0) throw std::runtime_error(PosixError("Gravar arquivo"));
    offset += static_cast<std::size_t>(written);
  }
  if (fsync(file) < 0) throw std::runtime_error(PosixError("Sincronizar arquivo"));
  if (hook != nullptr) {
    (void)hook->Call({});
    if (env.IsExceptionPending()) {
      unlinkat(parent, temporaryName.c_str(), 0);
      return false;
    }
  }
  if (exclusive) {
    if (linkat(parent, temporaryName.c_str(), parent, segments.back().c_str(), 0) < 0) {
      const int error = errno;
      unlinkat(parent, temporaryName.c_str(), 0);
      errno = error;
      throw std::runtime_error(PosixError("Instalar arquivo exclusivo"));
    }
    if (unlinkat(parent, temporaryName.c_str(), 0) < 0) {
      throw std::runtime_error(PosixError("Remover temporário após instalação"));
    }
  } else if (renameat(parent, temporaryName.c_str(), parent, segments.back().c_str()) < 0) {
    const int error = errno;
    unlinkat(parent, temporaryName.c_str(), 0);
    errno = error;
    throw std::runtime_error(PosixError("Instalar arquivo gravado"));
  }
  if (fsync(parent) < 0) throw std::runtime_error(PosixError("Sincronizar diretório"));
  return true;
}

Napi::Buffer<std::uint8_t> ReadFileAt(Napi::Env env, const std::string& root,
    const std::vector<std::string>& segments) {
  PosixHandles handles;
  const int parent = OpenParent(handles, root, segments, false);
  const int file = OpenFileAt(handles, parent, segments.back(), O_RDONLY, 0);
  VerifyRegularFile(file);
  struct stat info{};
  if (fstat(file, &info) < 0 || info.st_size < 0 ||
      static_cast<unsigned long long>(info.st_size) > kMaxFileSize) {
    throw std::runtime_error("Arquivo excede o limite de leitura segura.");
  }
  std::vector<std::uint8_t> data(static_cast<std::size_t>(info.st_size));
  std::size_t offset = 0;
  while (offset < data.size()) {
    const ssize_t readSize = read(file, data.data() + offset, data.size() - offset);
    if (readSize < 0 && errno == EINTR) continue;
    if (readSize <= 0) throw std::runtime_error(PosixError("Ler arquivo"));
    offset += static_cast<std::size_t>(readSize);
  }
  return Napi::Buffer<std::uint8_t>::Copy(env, data.data(), data.size());
}

void RenameAt(const std::string& root, const std::vector<std::string>& from,
    const std::vector<std::string>& to, bool replace) {
  PosixHandles handles;
  const int sourceParent = OpenParent(handles, root, from, false);
  const int targetParent = OpenParent(handles, root, to, false);
  struct stat info{};
  if (fstatat(sourceParent, from.back().c_str(), &info, AT_SYMLINK_NOFOLLOW) < 0) {
    throw std::runtime_error(PosixError("Validar origem do rename"));
  }
  if ((!S_ISREG(info.st_mode) && !S_ISDIR(info.st_mode)) ||
      (S_ISREG(info.st_mode) && info.st_nlink != 1)) {
    throw std::runtime_error("Origem do rename é link ou tipo de arquivo não permitido.");
  }
  int result = -1;
  if (replace) {
    result = renameat(sourceParent, from.back().c_str(), targetParent, to.back().c_str());
  } else {
#if defined(__linux__) && defined(SYS_renameat2)
    result = static_cast<int>(syscall(SYS_renameat2, sourceParent, from.back().c_str(),
        targetParent, to.back().c_str(), RENAME_NOREPLACE));
#elif defined(__APPLE__)
    result = renameatx_np(sourceParent, from.back().c_str(), targetParent,
        to.back().c_str(), RENAME_EXCL);
#else
    throw std::runtime_error("Rename exclusivo não está disponível nesta plataforma.");
#endif
  }
  if (result < 0) {
    throw std::runtime_error(PosixError("Renomear arquivo relativo ao diretório"));
  }
}

int OpenDirectoryPath(PosixHandles& handles, const std::string& root,
    const std::vector<std::string>& segments) {
  int current = OpenRoot(handles, root);
  for (const auto& segment : segments) current = OpenDirectoryAt(handles, current, segment, false);
  return current;
}

void MakeDirectoryAt(const std::string& root, const std::vector<std::string>& segments,
    bool recursive) {
  PosixHandles handles;
  const int parent = OpenParent(handles, root, segments, recursive);
  if (mkdirat(parent, segments.back().c_str(), 0755) == 0) return;
  if (errno == EEXIST && recursive) {
    OpenDirectoryAt(handles, parent, segments.back(), false);
    return;
  }
  throw std::runtime_error(PosixError("Criar diretório relativo"));
}

std::string KindAt(const std::string& root, const std::vector<std::string>& segments) {
  PosixHandles handles;
  const int parent = OpenParent(handles, root, segments, false);
  struct stat info{};
  if (fstatat(parent, segments.back().c_str(), &info, AT_SYMLINK_NOFOLLOW) < 0) {
    throw std::runtime_error(PosixError("Verificar tipo de arquivo"));
  }
  if (S_ISLNK(info.st_mode)) return "link";
  if (S_ISDIR(info.st_mode)) return "directory";
  if (S_ISREG(info.st_mode)) return "file";
  throw std::runtime_error("Tipo de arquivo não permitido.");
}

std::vector<std::string> ListDirectoryAt(int directory) {
  const int duplicate = dup(directory);
  if (duplicate < 0) throw std::runtime_error(PosixError("Duplicar handle de diretório"));
  DIR* stream = fdopendir(duplicate);
  if (stream == nullptr) {
    const int error = errno;
    close(duplicate);
    errno = error;
    throw std::runtime_error(PosixError("Listar diretório por handle"));
  }
  std::vector<std::string> names;
  errno = 0;
  while (dirent* entry = readdir(stream)) {
    const std::string name(entry->d_name);
    if (name != "." && name != "..") names.push_back(name);
  }
  const int readError = errno;
  closedir(stream);
  if (readError != 0) {
    errno = readError;
    throw std::runtime_error(PosixError("Listar diretório por handle"));
  }
  std::sort(names.begin(), names.end());
  return names;
}

void RemoveAt(const std::string& root, const std::vector<std::string>& segments) {
  PosixHandles handles;
  const int parent = OpenParent(handles, root, segments, false);
  struct stat info{};
  if (fstatat(parent, segments.back().c_str(), &info, AT_SYMLINK_NOFOLLOW) < 0) {
    throw std::runtime_error(PosixError("Verificar item antes de remover"));
  }
  if (!S_ISREG(info.st_mode) && !S_ISDIR(info.st_mode) && !S_ISLNK(info.st_mode)) {
    throw std::runtime_error("Tipo de arquivo não permitido para remoção.");
  }
  const int flags = S_ISDIR(info.st_mode) ? AT_REMOVEDIR : 0;
  if (unlinkat(parent, segments.back().c_str(), flags) < 0) {
    throw std::runtime_error(PosixError("Remover item relativo ao diretório"));
  }
}

#endif

Napi::Value WriteFileImpl(const Napi::CallbackInfo& info, bool withHook) {
  const Napi::Env env = info.Env();
  try {
    if (info.Length() != (withHook ? 6 : 5) || !info[3].IsBuffer() ||
        !info[4].IsBoolean() || (withHook && !info[5].IsFunction())) {
      throw std::runtime_error("writeFile espera root, caminho relativo, temporário, Buffer e exclusive.");
    }
    const std::string root = GetString(info[0], "root");
    const auto segments = SplitRelativePath(GetString(info[1], "caminho"));
    const auto temporarySegments = SplitRelativePath(GetString(info[2], "temporário"));
    if (temporarySegments.size() != 1) throw std::runtime_error("Temporário precisa ser um nome de arquivo.");
    const auto buffer = info[3].As<Napi::Buffer<std::uint8_t>>();
    if (buffer.Length() > kMaxFileSize) throw std::runtime_error("Arquivo excede o limite de gravação segura.");
    std::unique_ptr<Napi::Function> hook;
    if (withHook) hook = std::make_unique<Napi::Function>(info[5].As<Napi::Function>());
    if (!WriteFileAt(env, root, segments, temporarySegments[0], buffer.Data(),
        buffer.Length(), info[4].As<Napi::Boolean>().Value(), hook.get())) {
      return env.Undefined();
    }
    return env.Undefined();
  } catch (const std::exception& error) {
    Napi::Error::New(env, error.what()).ThrowAsJavaScriptException();
    return env.Undefined();
  }
}

Napi::Value WriteWikiFile(const Napi::CallbackInfo& info) {
  return WriteFileImpl(info, false);
}

Napi::Value WriteFileWithHook(const Napi::CallbackInfo& info) {
  return WriteFileImpl(info, true);
}

Napi::Value ReadWikiFile(const Napi::CallbackInfo& info) {
  const Napi::Env env = info.Env();
  try {
    if (info.Length() != 2) throw std::runtime_error("readFile espera root e caminho relativo.");
    const std::string root = GetString(info[0], "root");
    const auto segments = SplitRelativePath(GetString(info[1], "caminho"));
    return ReadFileAt(env, root, segments);
  } catch (const std::exception& error) {
    Napi::Error::New(env, error.what()).ThrowAsJavaScriptException();
    return env.Undefined();
  }
}

Napi::Value RenameFile(const Napi::CallbackInfo& info) {
  const Napi::Env env = info.Env();
  try {
    if (info.Length() != 4 || !info[3].IsBoolean()) {
      throw std::runtime_error("rename espera root, origem, destino e replace.");
    }
    const std::string root = GetString(info[0], "root");
    const auto from = SplitRelativePath(GetString(info[1], "origem"));
    const auto to = SplitRelativePath(GetString(info[2], "destino"));
    RenameAt(root, from, to, info[3].As<Napi::Boolean>().Value());
    return env.Undefined();
  } catch (const std::exception& error) {
    Napi::Error::New(env, error.what()).ThrowAsJavaScriptException();
    return env.Undefined();
  }
}

Napi::Value MakeDirectory(const Napi::CallbackInfo& info) {
  const Napi::Env env = info.Env();
  try {
    if (info.Length() != 3 || !info[2].IsBoolean()) {
      throw std::runtime_error("makeDirectory espera root, caminho relativo e recursive.");
    }
    MakeDirectoryAt(GetString(info[0], "root"),
        SplitRelativePath(GetString(info[1], "caminho")),
        info[2].As<Napi::Boolean>().Value());
    return env.Undefined();
  } catch (const std::exception& error) {
    Napi::Error::New(env, error.what()).ThrowAsJavaScriptException();
    return env.Undefined();
  }
}

Napi::Value GetKind(const Napi::CallbackInfo& info) {
  const Napi::Env env = info.Env();
  try {
    if (info.Length() != 2) throw std::runtime_error("kind espera root e caminho relativo.");
    const std::string kind = KindAt(GetString(info[0], "root"),
        SplitRelativePath(GetString(info[1], "caminho")));
    return Napi::String::New(env, kind);
  } catch (const std::exception& error) {
    Napi::Error::New(env, error.what()).ThrowAsJavaScriptException();
    return env.Undefined();
  }
}

Napi::Value ListDirectory(const Napi::CallbackInfo& info) {
  const Napi::Env env = info.Env();
  try {
    if (info.Length() != 2) throw std::runtime_error("listDirectory espera root e caminho relativo.");
    const std::string root = GetString(info[0], "root");
    const auto segments = SplitDirectoryPath(GetString(info[1], "caminho"));
    std::vector<std::string> names;
#ifdef _WIN32
    WinHandles handles;
    names = ListDirectoryAt(OpenDirectoryPath(handles, root, segments));
#else
    PosixHandles handles;
    names = ListDirectoryAt(OpenDirectoryPath(handles, root, segments));
#endif
    Napi::Array result = Napi::Array::New(env, names.size());
    for (std::size_t index = 0; index < names.size(); ++index) {
      result.Set(static_cast<std::uint32_t>(index), Napi::String::New(env, names[index]));
    }
    return result;
  } catch (const std::exception& error) {
    Napi::Error::New(env, error.what()).ThrowAsJavaScriptException();
    return env.Undefined();
  }
}

Napi::Value RemoveEntry(const Napi::CallbackInfo& info) {
  const Napi::Env env = info.Env();
  try {
    if (info.Length() != 2) throw std::runtime_error("remove espera root e caminho relativo.");
    RemoveAt(GetString(info[0], "root"),
        SplitRelativePath(GetString(info[1], "caminho")));
    return env.Undefined();
  } catch (const std::exception& error) {
    Napi::Error::New(env, error.what()).ThrowAsJavaScriptException();
    return env.Undefined();
  }
}

}  // namespace

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  exports.Set("writeFile", Napi::Function::New(env, WriteWikiFile));
  exports.Set("writeFileWithHook", Napi::Function::New(env, WriteFileWithHook));
  exports.Set("readFile", Napi::Function::New(env, ReadWikiFile));
  exports.Set("rename", Napi::Function::New(env, RenameFile));
  exports.Set("makeDirectory", Napi::Function::New(env, MakeDirectory));
  exports.Set("kind", Napi::Function::New(env, GetKind));
  exports.Set("listDirectory", Napi::Function::New(env, ListDirectory));
  exports.Set("remove", Napi::Function::New(env, RemoveEntry));
  return exports;
}

NODE_API_MODULE(safe_wiki_fs, Init)
