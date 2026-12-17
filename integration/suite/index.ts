// Ordem das suítes de integração. 04 gera a wiki; 05 e 06 dependem dela.
import type { Suite } from '../harness';
import { activationSuite } from './01-activation';
import { commandsSuite } from './02-commands';
import { settingsSuite } from './03-settings';
import { generateSuite } from './04-generate';
import { panelTreeSuite } from './05-panel-tree';
import { lintRefreshSuite } from './06-lint-refresh';

export const suites: Suite[] = [activationSuite, commandsSuite, settingsSuite, generateSuite, panelTreeSuite, lintRefreshSuite];
