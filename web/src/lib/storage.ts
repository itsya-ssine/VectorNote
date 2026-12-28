/** Browser storage that never throws (it can be disabled or full). */

function read(store: () => Storage, key: string): string | null {
  try {
    return store().getItem(key);
  } catch {
    return null;
  }
}

function write(store: () => Storage, key: string, value: string | null): void {
  try {
    if (value === null) store().removeItem(key);
    else store().setItem(key, value);
  } catch {
    // Not remembered; nothing else depends on it.
  }
}

const MODEL = "vectornote.model";
const COURSE = "vectornote.course";
const CHAT = "vectornote.chat";

export const loadModel = () => read(() => localStorage, MODEL);
export const storeModel = (name: string | null) => write(() => localStorage, MODEL, name);
/** The course to search in; null for all of them. */
export const loadCourse = () => read(() => localStorage, COURSE);
export const storeCourse = (name: string | null) => write(() => localStorage, COURSE, name);
/** The open conversation, per tab: a refresh reopens it, a new tab starts fresh. */
export const loadOpenChat = () => read(() => sessionStorage, CHAT);
export const storeOpenChat = (id: string | null) => write(() => sessionStorage, CHAT, id);
