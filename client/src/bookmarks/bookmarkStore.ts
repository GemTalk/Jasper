import * as vscode from 'vscode';
import { forgetBookmarkedObjects, markBookmarked, unmarkBookmarked } from './bookmarkedObjects';

/** A class or method, found by name in whichever session is active when it opens. */
export type CodeBookmark =
  | { kind: 'class'; dictionary: string; className: string }
  | {
      kind: 'method';
      dictionary: string;
      className: string;
      isMeta: boolean;
      selector: string;
    };

/** An object, kept only while the session it came from lasts: an OOP means nothing elsewhere. */
export interface ObjectBookmark {
  sessionId: number;
  oop: bigint;
  label: string;
}

export interface SavedBookmarks {
  /** False when the stored value isn't a list: the store then refuses to write over it. */
  readable: boolean;
  bookmarks: CodeBookmark[];
}

const STORAGE_KEY = 'gemstone.bookmarks';

function isCodeBookmark(value: unknown): value is CodeBookmark {
  if (typeof value !== 'object' || value === null) return false;
  const b = value as Record<string, unknown>;
  const named = typeof b.dictionary === 'string' && typeof b.className === 'string';
  if (b.kind === 'class') return named;
  return (
    b.kind === 'method' && named && typeof b.isMeta === 'boolean' && typeof b.selector === 'string'
  );
}

function sameCode(a: CodeBookmark, b: CodeBookmark): boolean {
  if (a.kind !== b.kind || a.dictionary !== b.dictionary || a.className !== b.className) {
    return false;
  }
  return (
    a.kind === 'class' ||
    (b.kind === 'method' && a.isMeta === b.isMeta && a.selector === b.selector)
  );
}

export class BookmarkStore {
  private readonly objects = new Map<number, ObjectBookmark[]>();
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;

  constructor(private readonly storage: vscode.Memento) {}

  codeBookmarks(): SavedBookmarks {
    const stored = this.storage.get<unknown>(STORAGE_KEY, []);
    if (!Array.isArray(stored)) return { readable: false, bookmarks: [] };
    return { readable: true, bookmarks: stored.filter(isCodeBookmark) };
  }

  isBookmarked(bookmark: CodeBookmark): boolean {
    return this.codeBookmarks().bookmarks.some((b) => sameCode(b, bookmark));
  }

  async addCode(bookmark: CodeBookmark): Promise<void> {
    const stored = this.writableEntries();
    if (stored.some((e) => isCodeBookmark(e) && sameCode(e, bookmark))) return;
    await this.save([...stored, bookmark]);
  }

  async removeCode(bookmark: CodeBookmark): Promise<void> {
    const stored = this.writableEntries();
    const remaining = stored.filter((e) => !(isCodeBookmark(e) && sameCode(e, bookmark)));
    if (remaining.length === stored.length) return;
    await this.save(remaining);
  }

  objectBookmarks(sessionId: number): ObjectBookmark[] {
    return [...(this.objects.get(sessionId) ?? [])];
  }

  /** Answers false when the object was already bookmarked in that session. */
  addObject(sessionId: number, oop: bigint, label: string): boolean {
    const list = this.objects.get(sessionId) ?? [];
    if (list.some((b) => b.oop === oop)) return false;
    this.objects.set(sessionId, [...list, { sessionId, oop, label }]);
    markBookmarked(sessionId, oop);
    this.changed.fire();
    return true;
  }

  removeObject(sessionId: number, oop: bigint): boolean {
    const list = this.objects.get(sessionId) ?? [];
    const remaining = list.filter((b) => b.oop !== oop);
    if (remaining.length === list.length) return false;
    this.objects.set(sessionId, remaining);
    unmarkBookmarked(sessionId, oop);
    this.changed.fire();
    return true;
  }

  /** Drops the session's object bookmarks and answers their OOPs. */
  forgetSession(sessionId: number): bigint[] {
    const list = this.objects.get(sessionId) ?? [];
    this.objects.delete(sessionId);
    forgetBookmarkedObjects(sessionId);
    if (list.length > 0) this.changed.fire();
    return list.map((b) => b.oop);
  }

  /** Every stored entry, those this version can't read included, so a save never drops one. */
  private writableEntries(): unknown[] {
    const stored = this.storage.get<unknown>(STORAGE_KEY, []);
    if (!Array.isArray(stored)) {
      throw new Error("Your saved bookmarks can't be read, so Jasper won't change them.");
    }
    return stored;
  }

  private async save(entries: unknown[]): Promise<void> {
    await this.storage.update(STORAGE_KEY, entries);
    this.changed.fire();
  }
}
