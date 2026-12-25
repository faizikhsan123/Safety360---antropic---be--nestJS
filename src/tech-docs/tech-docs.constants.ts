/** Laravel `config('safety360.tech_docs')` and `TechDocService::PDF_MIME`. */
export const PDF_MIME = 'application/pdf';
export const TECH_DOCS = {
  /** The one private disk (Laravel `TECH_DOCS_DISK`, default `local`); rows of another disk are never served. */
  disk: 'local',
  maxFileMb: 10,
  /** Folder levels below the root (a folder directly under the root is level 1). */
  maxDepth: 5,
  maxNameLength: 150,
  /** Area code => label shown to users (the two virtual root folders). */
  roots: { GAS: 'Gas', IC: 'ER' } as Readonly<Record<string, string>>,
} as const;

/** Eloquent morph classes stored in activity_log.subject_type (the Laravel rows keep working). */
export const TECH_DOC_FOLDER_MORPH = 'App\\Models\\TechDocFolder';
export const TECH_DOC_FILE_MORPH = 'App\\Models\\TechDocFile';
