import { QueryExecutor } from './types';
import { compileClassDefinition } from './compileClassDefinition';
import { ClassRedefinition, redefineClass } from './redefineClass';
import { classNameFromDefinition, dictNameFromDefinition } from '../classDefinitionText';
import { describeRedefinition } from '../classRedefinition/classRedefinitionNotice';

export interface SavedClassDefinition {
  className: string;
  /** What the save did to the class's methods and subclasses; undefined when the source names
   *  no class Jasper can read, and was compiled as it stands. */
  redefinition?: ClassRedefinition;
}

/**
 * Save a class definition as Jasper's definition editor does, for a caller that has only the
 * source (the MCP tools): a shape change keeps the class's methods and gives its subclasses new
 * versions (see `redefineClass`). The class and dictionary are the ones the source names; with
 * no `inDictionary:`, the class is looked for where the symbol list finds it first.
 */
export function saveClassDefinition(execute: QueryExecutor, source: string): SavedClassDefinition {
  const className = classNameFromDefinition(source);
  if (!className) return { className: compileClassDefinition(execute, source) };
  const redefinition = redefineClass(execute, source, className, dictNameFromDefinition(source));
  return { className: redefinition.className, redefinition };
}

/** What an agent is told a save did, every method and subclass left behind named with why. */
export function savedClassDefinitionText(saved: SavedClassDefinition): string {
  const detail = saved.redefinition
    ? describeRedefinition(saved.redefinition, { all: true }).detail
    : '';
  return detail ? `Class: ${saved.className}. ${detail}` : `Class: ${saved.className}`;
}
