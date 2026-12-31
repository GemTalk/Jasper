import { QueryExecutor } from './types';
import { escapeString } from './util';

// Move a class from one dictionary to another. Not committed automatically.
// Refuses when the target already binds the name to anything but this class: `at:put:` would
// silently replace it. A name declared with no value (nil) is refused too, as filling it changes
// what code testing it for nil does, and Undo could not restore the nil. Binds in the target before removing from the source, so a target that
// cannot be written raises with the class still in place. One dictionary can be on the symbol
// list twice, so the removal is skipped when source and target are the same object.
export function moveClass(
  execute: QueryExecutor,
  srcDictIndex: number,
  destDictIndex: number,
  className: string,
): string {
  const esc = escapeString(className);
  // Callers read the start of the success reply to tell it worked; don't reword it without them
  // (__tests__/successReplies.test.ts fails and names each one).
  const code = `| cls srcDict destDict existing |
srcDict := System myUserProfile symbolList at: ${srcDictIndex}.
destDict := System myUserProfile symbolList at: ${destDictIndex}.
cls := srcDict at: #'${esc}' ifAbsent: [nil].
cls ifNil: [^ 'Class not found in source dictionary: ${esc}'].
existing := destDict at: #'${esc}' ifAbsent: [cls].
existing ifNil: [^ destDict name , ' already declares ${esc}, with no value. Moving the class there would fill it in.'].
existing == cls
  ifFalse: [^ destDict name , ' already has ${esc}. Moving it there would replace it.'].
destDict at: #'${esc}' put: cls.
srcDict == destDict ifFalse: [srcDict removeKey: #'${esc}'].
'Moved class: ' , cls name`;
  return execute(code);
}
