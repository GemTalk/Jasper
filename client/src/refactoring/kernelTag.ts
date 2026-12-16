/**
 * The "kernel" tag a preview card carries when its change is to a kernel class. Kernel classes
 * are bound in `Globals` (see queries/isKernelClass.ts), so the change's own dictionary says it
 * without another trip to the stone. The change is still offered: GemStone decides whether this
 * user may make it, and a refused change is reported with the apply's other failures.
 */
export function isKernelDictionary(dictName: string | null | undefined): boolean {
  return dictName === 'Globals';
}

export const KERNEL_TAG_TITLE = 'A GemStone kernel class: GemStone may refuse to change it';

export function kernelTag(dictName: string | null | undefined): string {
  return isKernelDictionary(dictName)
    ? `<span class="badge kernel" title="${KERNEL_TAG_TITLE}">kernel</span>`
    : '';
}
