import { classLookupExpr, escapeString } from '../queries/util';
import { dictionaryLookup } from '../globalsBrowser/queries/getGlobalsForDictionary';

/** What Inspect on an Explorer row evaluates, and the name its Inspector shows. */
export interface InspectTarget {
  code: string;
  label: string;
}

export function dictionaryInspectTarget(dictName: string, dictIndex: number): InspectTarget {
  return { code: dictionaryLookup(dictName, dictIndex), label: dictName };
}

export function classInspectTarget(className: string, dict: number | string): InspectTarget {
  return { code: classOrRaise(className, dict), label: className };
}

export function methodInspectTarget(
  className: string,
  dict: number | string,
  isMeta: boolean,
  selector: string,
): InspectTarget {
  const behavior = `${classOrRaise(className, dict)}${isMeta ? ' class' : ''}`;
  return {
    code: `${behavior} compiledMethodAt: #'${escapeString(selector)}'`,
    label: `${className}${isMeta ? ' class' : ''}>>${selector}`,
  };
}

// classLookupExpr answers nil for a class removed since the pane was drawn, and an
// Inspector on nil would pass for the class.
function classOrRaise(className: string, dict: number | string): string {
  const esc = escapeString(className);
  return `((${classLookupExpr(className, dict)}) ifNil: [Error signal: 'No class named ${esc} is in that dictionary any more'])`;
}
