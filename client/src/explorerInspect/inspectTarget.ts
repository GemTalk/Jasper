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

// A class's or method's Inspector names its dictionary, as the Globals view's do, so two
// same-named classes' tabs can be told apart.
export function classInspectTarget(
  className: string,
  dict: number | string,
  dictName: string,
): InspectTarget {
  return { code: classOrRaise(className, dict), label: `${className} (${dictName})` };
}

export function methodInspectTarget(
  className: string,
  dict: number | string,
  dictName: string,
  isMeta: boolean,
  selector: string,
): InspectTarget {
  const side = isMeta ? ' class' : '';
  return {
    code: `${classOrRaise(className, dict)}${side} compiledMethodAt: #'${escapeString(selector)}'`,
    label: `${className}${side}>>${selector} (${dictName})`,
  };
}

// classLookupExpr answers nil for a class removed since the pane was drawn, and an
// Inspector on nil would pass for the class.
function classOrRaise(className: string, dict: number | string): string {
  const esc = escapeString(className);
  return `((${classLookupExpr(className, dict)}) ifNil: [Error signal: 'No class named ${esc} is in that dictionary any more'])`;
}
