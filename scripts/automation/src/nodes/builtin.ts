/**
 * THE list of built-in node types. Adding a type is one import and one entry
 * here; the registry, the loader, the plan and (later) the canvas palette all
 * read this array and nothing else.
 */

import type { NodeType } from './node-type.ts';
import { composeNode } from './types/compose.ts';
import { decideNode } from './types/decide.ts';
import { fileNode } from './types/file.ts';
import { filterNode } from './types/filter.ts';
import { codeNode } from './types/code.ts';
import { forEachNode } from './types/for-each.ts';
import { googleNode } from './types/google.ts';
import { guardNode } from './types/guard.ts';
import { httpNode } from './types/http.ts';
import { ifNode } from './types/if.ts';
import { newOnlyNode } from './types/new-only.ts';
import { notifyNode } from './types/notify.ts';
import { publishNode } from './types/publish.ts';
import { setNode } from './types/set.ts';
import { tableNode } from './types/table.ts';
import { writeNode } from './types/write.ts';

export const BUILTIN_NODE_TYPES: readonly NodeType[] = [
  setNode,
  ifNode,
  filterNode,
  forEachNode,
  googleNode,
  fileNode,
  notifyNode,
  newOnlyNode,
  decideNode,
  writeNode,
  guardNode,
  codeNode,
  tableNode,
  composeNode,
  publishNode,
  httpNode,
];
