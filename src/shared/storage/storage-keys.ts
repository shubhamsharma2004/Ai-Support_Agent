// One place that defines how uploaded files are laid out in storage:
//   <orgId>/<knowledgeBaseId>/<documentId>.<ext>
// Files are stored under ids we generate; the user's filename is never part of the path.
// Grouping by org and knowledge base lets a whole KB be removed with one prefix delete.

export function documentStorageKey(
  orgId: string,
  knowledgeBaseId: string,
  documentId: string,
  mimeType: string,
): string {
  const extension = mimeType === 'application/pdf' ? '.pdf' : '.txt';
  return `${orgId}/${knowledgeBaseId}/${documentId}${extension}`;
}

export function knowledgeBaseStoragePrefix(orgId: string, knowledgeBaseId: string): string {
  return `${orgId}/${knowledgeBaseId}/`;
}

export function organizationStoragePrefix(orgId: string): string {
  return `${orgId}/`;
}
