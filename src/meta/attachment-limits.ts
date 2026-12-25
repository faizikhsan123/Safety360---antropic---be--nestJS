/**
 * Single source of truth for every upload (config safety360.attachments), per parent record; images (kind photo) and files
 * (kind document, PDF) are counted separately and a soft-deleted attachment does not count (K144). Exposed by
 * GET /api/v1/meta/attachment-limits; the upload endpoints of M3 read the same constant.
 */
export const ATTACHMENT_LIMITS = { max_images: 3, max_files: 2, max_image_mb: 10, max_file_mb: 20 } as const;
