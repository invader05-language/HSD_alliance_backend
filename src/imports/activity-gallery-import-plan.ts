export interface SourceMediaEntry {
  sourcePath: string
  sha256: string
  mimeType: string
  byteSize: number
  width?: number
  height?: number
}

export interface ActivityGalleryImportPlanItem extends SourceMediaEntry {
  stableKey: string
  batchId: string
  directory: string
  module: 'activity' | 'gallery' | 'project'
  role: 'cover' | 'detail'
  sortOrder: number
  activityId?: string
  galleryId?: string
  projectSlug?: string
}

export interface ActivityGalleryImportPlan {
  batchId: string
  items: ActivityGalleryImportPlanItem[]
}

function directoryOf(sourcePath: string): string {
  const normalized = sourcePath.replaceAll('\\', '/').replace(/^\/+/, '')
  const slash = normalized.indexOf('/')
  return slash === -1 ? normalized : normalized.slice(0, slash)
}

export function buildActivityGalleryImportPlan(input: {
  batchId: string
  entries: SourceMediaEntry[]
  selectedDirectories: string[]
  module?: 'activity' | 'gallery' | 'project'
  projectSlug?: string
}): ActivityGalleryImportPlan {
  const module = input.module ?? 'gallery'
  if (module === 'project' && !input.projectSlug?.trim()) {
    throw new Error('PROJECT_SLUG_REQUIRED')
  }
  const selected = new Set(input.selectedDirectories)
  const seen = new Set<string>()
  const items: ActivityGalleryImportPlanItem[] = []
  for (const entry of input.entries) {
    const directory = directoryOf(entry.sourcePath)
    if (!selected.has(directory)) continue
    const normalizedHash = entry.sha256.toLowerCase()
    const moduleIdentity = module === 'project' ? input.projectSlug!.trim() : directory
    const stableKey = `${input.batchId}:${module}:${moduleIdentity}:${normalizedHash}`
    if (seen.has(stableKey)) continue
    seen.add(stableKey)
    items.push({
      ...entry,
      sha256: normalizedHash,
      stableKey,
      batchId: input.batchId,
      directory,
      module,
      ...(module === 'project' ? { projectSlug: input.projectSlug!.trim() } : {}),
      role: 'detail',
      sortOrder: items.filter((item) => item.directory === directory && item.module === module && (module !== 'project' || item.projectSlug === input.projectSlug!.trim())).length,
    })
  }
  return { batchId: input.batchId, items }
}
