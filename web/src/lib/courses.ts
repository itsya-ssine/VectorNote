import type { DocumentInfo } from "./types";

/** The courses that have documents, by name. */
export function listCourses(docs: DocumentInfo[]): string[] {
  const names = new Set(docs.flatMap((d) => (d.course === null ? [] : [d.course])));
  return [...names].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

export interface CourseGroup {
  /** Null for the documents outside any course. */
  course: string | null;
  docs: DocumentInfo[];
}

/** The documents by course; those outside any course come last. */
export function groupByCourse(docs: DocumentInfo[]): CourseGroup[] {
  const groups: CourseGroup[] = listCourses(docs).map((course) => ({
    course,
    docs: docs.filter((d) => d.course === course),
  }));
  const others = docs.filter((d) => d.course === null);
  return others.length > 0 ? [...groups, { course: null, docs: others }] : groups;
}

/** The name of a document inside its course. */
export function nameInCourse(doc: DocumentInfo): string {
  return doc.course === null ? doc.name : doc.name.slice(doc.course.length + 1);
}

/**
 * The files to search in, or undefined for everything, so that new uploads are included.
 * `docs` are the searchable documents.
 */
export function searchScope(
  docs: DocumentInfo[],
  excluded: string[],
  course: string | null,
): string[] | undefined {
  if (course === null && excluded.length === 0) return undefined;
  return docs
    .filter((d) => (course === null || d.course === course) && !excluded.includes(d.name))
    .map((d) => d.name);
}
