import { memo, useState, useEffect, useMemo, useCallback } from 'react'
import { X, Save, Disc, Loader2, ChevronDown } from 'lucide-react'
import { useAppStore } from '../store/appStore'

interface FileMetadata {
    title?: string
    artist?: string
    album?: string
    year?: string
    genre?: string
    comment?: string
    track?: string
    author?: string
    subject?: string
    keywords?: string
    description?: string
    creator?: string
    producer?: string
    created?: string
    modified?: string
    pageCount?: string
    fileName?: string
    fileType?: string
    fileExt?: string
    mimeType?: string
    fileSize?: string
    fileCreated?: string
    fileModified?: string
    [key: string]: string | undefined
}

type FileCategory = 'audio' | 'video' | 'image' | 'document' | 'other'

const AUDIO_EXTS = new Set(['mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a'])
const VIDEO_EXTS = new Set(['mp4', 'mkv', 'avi', 'mov', 'webm'])
const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'heic'])
const DOC_EXTS = new Set(['pdf', 'doc', 'docx', 'txt', 'md', 'rtf', 'odt', 'epub'])

const getFileCategory = (filePath: string): FileCategory => {
    const ext = filePath.split('.').pop()?.toLowerCase() || ''
    if (AUDIO_EXTS.has(ext)) return 'audio'
    if (VIDEO_EXTS.has(ext)) return 'video'
    if (IMAGE_EXTS.has(ext)) return 'image'
    if (DOC_EXTS.has(ext)) return 'document'
    return 'other'
}

const READ_ONLY_KEYS = new Set([
    'fileName',
    'fileType',
    'fileExt',
    'mimeType',
    'fileSize',
    'fileCreated',
    'fileModified',
    'pageCount',
])

const isReadOnlyKey = (key: string) => {
    if (READ_ONLY_KEYS.has(key)) return true
    if (key === 'SourceFile') return true
    if (key.startsWith('File:')) return true
    if (key.startsWith('System:')) return true
    if (key.startsWith('Composite:')) return true
    if (key.startsWith('ExifTool:')) return true
    return false
}

interface AdvancedInputProps {
    label: string
    field: string
    value: string
    original: string
    placeholder: string
    onFieldChange: (field: string, val: string) => void
    multiline?: boolean
    readOnly?: boolean
}

const AdvancedInput = memo(function AdvancedInput({
    label,
    field,
    value,
    original,
    placeholder,
    onFieldChange,
    multiline = false,
    readOnly = false,
}: AdvancedInputProps) {
    const isModified = !readOnly && value !== original

    return (
        <div className="space-y-1">
            <div className="flex items-center justify-between">
                <label className="text-[10px] font-bold text-neutral-500 uppercase tracking-wider ml-0.5 font-mono">
                    {label}
                </label>
                {isModified && !readOnly && (
                    <button
                        type="button"
                        onClick={() => onFieldChange(field, original)}
                        className="text-[10px] font-mono text-blue-400 hover:text-blue-300 bg-blue-500/10 border border-blue-500/30 px-1.5 py-0.5 rounded transition-colors"
                    >
                        RESET
                    </button>
                )}
            </div>
            <div className="relative">
                {multiline ? (
                    <textarea
                        value={value}
                        onChange={e => onFieldChange(field, e.target.value)}
                        placeholder={placeholder || original || 'Empty'}
                        rows={3}
                        readOnly={readOnly}
                        className={`w-full bg-[#0d0d0d] border rounded-md px-3 py-2 text-xs text-neutral-100 focus:outline-none transition-colors resize-none custom-scrollbar ${
                            readOnly
                                ? 'border-[#1c1c1c] text-neutral-400 cursor-default'
                                : isModified
                                    ? 'border-blue-500/50 focus:border-blue-400 bg-blue-500/5'
                                    : 'border-[#242424] focus:border-[#3a3a3a] focus:bg-[#121212]'
                        }`}
                    />
                ) : (
                    <input
                        type="text"
                        value={value}
                        onChange={e => onFieldChange(field, e.target.value)}
                        placeholder={placeholder || original || 'Empty'}
                        readOnly={readOnly}
                        className={`w-full bg-[#0d0d0d] border rounded-md px-3 py-2 text-xs text-neutral-100 focus:outline-none transition-colors ${
                            readOnly
                                ? 'border-[#1c1c1c] text-neutral-400 cursor-default'
                                : isModified
                                    ? 'border-blue-500/50 focus:border-blue-400 bg-blue-500/5'
                                    : 'border-[#242424] focus:border-[#3a3a3a] focus:bg-[#121212]'
                        }`}
                    />
                )}
            </div>
            {isModified && original && (
                <div className="text-[10px] text-neutral-500 ml-0.5 truncate font-mono">
                    Original: "{original.length > 50 ? original.substring(0, 50) + '...' : original}"
                </div>
            )}
        </div>
    )
})

const INITIAL_TAG_LIMIT = 35

export default function MetadataModal() {
    const editingTaskId = useAppStore(state => state.editingTaskId)
    const tasks = useAppStore(state => state.tasks)
    const setEditingTask = useAppStore(state => state.setEditingTask)
    const updateTask = useAppStore(state => state.updateTask)
    const addLog = useAppStore(state => state.addLog)

    const task = tasks.find(t => t.id === editingTaskId)

    const [metadata, setMetadata] = useState<FileMetadata>({})
    const [initialMetadata, setInitialMetadata] = useState<Record<string, string>>({})
    const [isLoading, setIsLoading] = useState(true)
    const [metadataError, setMetadataError] = useState<string | null>(null)
    const [isSaving, setIsSaving] = useState(false)
    const [saveMode, setSaveMode] = useState<'original' | 'conversion' | null>(null)
    const [tagSearch, setTagSearch] = useState('')
    const [showAllTags, setShowAllTags] = useState(false)

    const handleClose = useCallback(() => setEditingTask(null), [setEditingTask])

    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                event.preventDefault()
                handleClose()
            }
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    }, [handleClose])

    useEffect(() => {
        if (!task || !window.electron?.invoke) return

        let mounted = true
        setIsLoading(true)
        setMetadataError(null)
        setMetadata(task.metadata || {})
        setInitialMetadata(task.metadata || {})
        setTagSearch('')
        setShowAllTags(false)

        window.electron.invoke('readMetadata', task.file.path)
            .then((data: FileMetadata) => {
                if ((data as unknown as { success?: boolean }).success === false) {
                    throw new Error(data.error || 'Metadata could not be read')
                }
                if (mounted) {
                    const merged = { ...data, ...(task.metadata || {}) }
                    setMetadata(merged)

                    const cleanInitial: Record<string, string> = {}
                    Object.entries(merged).forEach(([key, value]) => {
                        if (value !== undefined && value !== null) cleanInitial[key] = value
                    })
                    setInitialMetadata(cleanInitial)
                    setIsLoading(false)
                }
            })
            .catch((err: unknown) => {
                const message = err instanceof Error ? err.message : 'Metadata could not be read'
                if (mounted) {
                    setIsLoading(false)
                    setMetadataError(message)
                }
            })

        return () => { mounted = false }
    }, [task])

    const handleChange = useCallback((key: string, value: string) => {
        setMetadata(prev => ({ ...prev, [key]: value }))
    }, [])

    const allTagEntries = useMemo(() => {
        const entries = Object.keys(metadata)
            .filter(k => metadata[k] !== undefined && k !== '__strip_all')
            .map(k => {
                const hasGroup = k.includes(':')
                const parts = k.split(':')
                const group = hasGroup ? parts[0] : 'General'
                const name = hasGroup ? parts.slice(1).join(':') : k
                return {
                    key: k,
                    group,
                    name,
                    value: metadata[k] || '',
                    readOnly: isReadOnlyKey(k),
                }
            })
        const search = tagSearch.trim().toLowerCase()
        const filtered = search.length === 0
            ? entries
            : entries.filter(e =>
                e.key.toLowerCase().includes(search) ||
                e.group.toLowerCase().includes(search) ||
                e.name.toLowerCase().includes(search) ||
                e.value.toLowerCase().includes(search),
            )

        return filtered.sort((a, b) => {
            if (a.readOnly !== b.readOnly) return a.readOnly ? 1 : -1
            const g = a.group.localeCompare(b.group)
            if (g !== 0) return g
            return a.name.localeCompare(b.name)
        })
    }, [metadata, tagSearch])

    if (!task) return null

    const getCleanMetadata = (): Record<string, string> => {
        const clean: Record<string, string> = {}
        Object.entries(metadata).forEach(([key, value]) => {
            if (value !== undefined && value !== null) {
                if (!isReadOnlyKey(key) && (value !== initialMetadata[key] || task.metadata?.[key] !== undefined)) {
                    clean[key] = value
                }
            }
        })
        return clean
    }

    const logChanges = (newMetadata: Record<string, string>) => {
        const changes: string[] = []
        const allKeys = new Set([...Object.keys(initialMetadata), ...Object.keys(newMetadata)])

        allKeys.forEach(key => {
            const oldVal = initialMetadata[key]
            const newVal = newMetadata[key]
            if (oldVal !== newVal) {
                changes.push(`${key}: "${oldVal || ''}" -> "${newVal || ''}"`)
            }
        })

        if (changes.length > 0) {
            addLog(`METADATA CHANGES:\n${changes.join('\n')}`)
        } else {
            addLog('METADATA: No changes detected.')
        }
    }

    const handleSaveToOriginal = async () => {
        if (!window.electron?.invoke) return
        setSaveMode('original')
        setIsSaving(true)

        try {
            const cleanMetadata = getCleanMetadata()
            logChanges(cleanMetadata)

            const result = await window.electron.invoke('writeMetadata', {
                filePath: task.file.path,
                metadata: cleanMetadata,
            })
            if (!result?.success) throw new Error(result?.error || 'Metadata could not be saved')
            addLog(`METADATA: Updated original file ${task.file.name}`)
            updateTask(task.id, { metadata: cleanMetadata })
            handleClose()
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : 'Metadata could not be saved'
            setMetadataError(message)
            addLog(`ERROR: Failed to write metadata - ${message}`)
        } finally {
            setIsSaving(false)
            setSaveMode(null)
        }
    }

    const handleApplyForConversion = () => {
        const cleanMetadata = getCleanMetadata()
        logChanges(cleanMetadata)
        updateTask(task.id, { metadata: cleanMetadata })
        addLog(`METADATA: Staged changes for conversion of ${task.file.name}`)
        handleClose()
    }

    const fileCategory = getFileCategory(task.file.path || task.file.name)

    const handleExtendedChange = (oldKey: string, newKey: string, newValue: string) => {
        if (isReadOnlyKey(oldKey)) return
        setMetadata(prev => {
            const next = { ...prev }
            if (oldKey !== newKey) {
                delete next[oldKey]
            }
            next[newKey] = newValue
            return next
        })
    }

    const handleDeleteTag = (key: string) => {
        if (isReadOnlyKey(key)) return
        setMetadata(prev => {
            const next = { ...prev }
            delete next[key]
            return next
        })
    }

    const handleAddTag = () => {
        setMetadata(prev => ({
            ...prev,
            ['NEW_TAG_' + Date.now().toString().slice(-4)]: '',
        }))
    }

    const handleStripAllMetadata = () => {
        setMetadata(prev => {
            const next: FileMetadata = { __strip_all: 'true' }
            Object.entries(prev).forEach(([key, val]) => {
                if (isReadOnlyKey(key) && val !== undefined) {
                    next[key] = val
                }
            })
            return next
        })
        addLog(`METADATA: Marked ${task.file.name} to strip all editable metadata`)
    }

    const visibleTagEntries =
        showAllTags || tagSearch.trim().length > 0
            ? allTagEntries
            : allTagEntries.slice(0, INITIAL_TAG_LIMIT)

    const renderField = (label: string, field: string, placeholder: string, multiline = false, readOnly = false) => (
        <AdvancedInput
            label={label}
            field={field}
            value={metadata[field] || ''}
            original={initialMetadata[field] || ''}
            placeholder={placeholder}
            onFieldChange={handleChange}
            multiline={multiline}
            readOnly={readOnly}
        />
    )

    return (
        <div
            className="fixed inset-0 bg-black/80 z-[100] flex items-center justify-center p-4 font-sans"
            onClick={handleClose}
        >
            <div
                role="dialog"
                aria-modal="true"
                aria-label={`Metadata Inspector for ${task.file.name}`}
                className="bg-[#0a0a0a] border border-[#242424] rounded-lg w-full max-w-2xl shadow-2xl overflow-hidden flex flex-col max-h-[88vh]"
                onClick={e => e.stopPropagation()}
            >
                {/* Header */}
                <div className="h-11 shrink-0 bg-[#111] border-b border-[#1f1f1f] px-4 flex items-center justify-between gap-3 font-mono">
                    <div className="flex items-center gap-2.5 min-w-0">
                        <span className="text-xs font-bold tracking-wider text-neutral-200 shrink-0">METADATA_INSPECTOR</span>
                        <span className="text-neutral-700">/</span>
                        <span className="text-xs text-neutral-400 truncate" title={task.file.name}>{task.file.name}</span>
                        <span className="px-1.5 py-0.5 rounded bg-[#1a1a1a] border border-[#282828] text-[10px] text-neutral-400 uppercase shrink-0">
                            {fileCategory}
                        </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                        <button
                            type="button"
                            onClick={handleStripAllMetadata}
                            title="Clear all editable metadata tags (Privacy Clean)"
                            className={`px-2 py-1 rounded text-[10px] border transition-colors ${
                                metadata.__strip_all === 'true'
                                    ? 'bg-red-500/20 border-red-500/40 text-red-300'
                                    : 'bg-[#181818] hover:bg-[#222] border-[#2c2c2c] text-neutral-300'
                            }`}
                        >
                            {metadata.__strip_all === 'true' ? 'STRIP STAGED' : 'STRIP ALL'}
                        </button>
                        <button
                            type="button"
                            onClick={handleClose}
                            aria-label="Close metadata editor"
                            className="p-1.5 rounded hover:bg-[#1f1f1f] text-neutral-400 hover:text-neutral-200 transition-colors shrink-0"
                        >
                            <X className="w-4 h-4" />
                        </button>
                    </div>
                </div>

                {/* Scrollable Content — isolated paint/layout containment for 60fps scrolling */}
                <div
                    className="p-5 overflow-y-auto overflow-x-hidden custom-scrollbar flex-1 min-h-0 space-y-6"
                    style={{ contain: 'content' }}
                >
                    {metadataError && (
                        <p role="alert" className="text-xs font-mono text-amber-400 bg-amber-500/10 border border-amber-500/30 rounded px-3 py-2">
                            {metadataError}
                        </p>
                    )}

                    {isLoading ? (
                        <div className="flex flex-col items-center justify-center py-16 text-neutral-500 gap-3 font-mono">
                            <Loader2 className="w-6 h-6 animate-spin text-blue-400" />
                            <p className="text-xs">Reading file metadata...</p>
                        </div>
                    ) : (
                        <>
                            {/* Standard Tags Section */}
                            {fileCategory === 'audio' && (
                                <div className="space-y-5">
                                    <div>
                                        <h3 className="text-[11px] font-mono font-bold text-neutral-400 uppercase tracking-wider mb-3">Core Info</h3>
                                        <div className="grid grid-cols-2 gap-3">
                                            <div className="col-span-2">{renderField('Title', 'title', 'Track Title')}</div>
                                            <div>{renderField('Artist', 'artist', 'Artist')}</div>
                                            <div>{renderField('Album', 'album', 'Album')}</div>
                                            <div>{renderField('Album Artist', 'albumArtist', 'Album Artist')}</div>
                                            <div>{renderField('Composer', 'composer', 'Composer')}</div>
                                        </div>
                                    </div>

                                    <div>
                                        <h3 className="text-[11px] font-mono font-bold text-neutral-400 uppercase tracking-wider mb-3">Track Details</h3>
                                        <div className="grid grid-cols-3 gap-3">
                                            <div>{renderField('Year', 'year', 'YYYY')}</div>
                                            <div>{renderField('Track No.', 'track', '1')}</div>
                                            <div>{renderField('Genre', 'genre', 'Genre')}</div>
                                        </div>
                                    </div>

                                    <div>
                                        <h3 className="text-[11px] font-mono font-bold text-neutral-400 uppercase tracking-wider mb-3">Content</h3>
                                        <div className="space-y-3">
                                            {renderField('Comment', 'comment', 'Add a comment...')}
                                            {renderField('Lyrics', 'lyrics', 'Add lyrics...', true)}
                                        </div>
                                    </div>

                                    <div>
                                        <h3 className="text-[11px] font-mono font-bold text-neutral-400 uppercase tracking-wider mb-3">Technical & Legal</h3>
                                        <div className="grid grid-cols-2 gap-3">
                                            {renderField('Copyright', 'copyright', 'Copyright notice')}
                                            {renderField('Encoder', 'encoder', 'Encoded by...')}
                                        </div>
                                    </div>
                                </div>
                            )}

                            {fileCategory === 'document' && (
                                <div className="space-y-5">
                                    <div>
                                        <h3 className="text-[11px] font-mono font-bold text-neutral-400 uppercase tracking-wider mb-3">Document Info</h3>
                                        <div className="grid grid-cols-2 gap-3">
                                            <div className="col-span-2">{renderField('Title', 'title', 'Document Title')}</div>
                                            <div>{renderField('Author', 'author', 'Author')}</div>
                                            <div>{renderField('Subject', 'subject', 'Subject')}</div>
                                            <div className="col-span-2">{renderField('Keywords', 'keywords', 'keyword1; keyword2')}</div>
                                            <div>{renderField('Created', 'created', 'Creation date')}</div>
                                            <div>{renderField('Modified', 'modified', 'Modified date')}</div>
                                            <div>{renderField('Pages', 'pageCount', 'Page count', false, true)}</div>
                                        </div>
                                    </div>

                                    <div>
                                        <h3 className="text-[11px] font-mono font-bold text-neutral-400 uppercase tracking-wider mb-3">Description & Notes</h3>
                                        <div className="space-y-3">
                                            {renderField('Description', 'description', 'Summary or abstract', true)}
                                            {renderField('Comment', 'comment', 'Add a comment...', true)}
                                        </div>
                                    </div>

                                    <div>
                                        <h3 className="text-[11px] font-mono font-bold text-neutral-400 uppercase tracking-wider mb-3">Production</h3>
                                        <div className="grid grid-cols-2 gap-3">
                                            {renderField('Creator', 'creator', 'Creator Tool')}
                                            {renderField('Producer', 'producer', 'Producer')}
                                        </div>
                                    </div>
                                </div>
                            )}

                            {fileCategory === 'video' && (
                                <div className="space-y-5">
                                    <div>
                                        <h3 className="text-[11px] font-mono font-bold text-neutral-400 uppercase tracking-wider mb-3">Video Info</h3>
                                        <div className="grid grid-cols-2 gap-3">
                                            <div className="col-span-2">{renderField('Title', 'title', 'Video Title')}</div>
                                            <div>{renderField('Author', 'author', 'Author')}</div>
                                            <div>{renderField('Creator', 'creator', 'Creator')}</div>
                                            <div>{renderField('Year', 'year', 'YYYY')}</div>
                                            <div>{renderField('Genre', 'genre', 'Genre')}</div>
                                        </div>
                                    </div>

                                    <div>
                                        <h3 className="text-[11px] font-mono font-bold text-neutral-400 uppercase tracking-wider mb-3">Content</h3>
                                        <div className="space-y-3">
                                            {renderField('Description', 'description', 'Description', true)}
                                            {renderField('Comment', 'comment', 'Add a comment...')}
                                        </div>
                                    </div>

                                    <div>
                                        <h3 className="text-[11px] font-mono font-bold text-neutral-400 uppercase tracking-wider mb-3">Technical & Legal</h3>
                                        <div className="grid grid-cols-2 gap-3">
                                            {renderField('Copyright', 'copyright', 'Copyright notice')}
                                            {renderField('Encoder', 'encoder', 'Encoded by...')}
                                            {renderField('Producer', 'producer', 'Producer')}
                                        </div>
                                    </div>
                                </div>
                            )}

                            {fileCategory === 'image' && (
                                <div className="space-y-5">
                                    <div>
                                        <h3 className="text-[11px] font-mono font-bold text-neutral-400 uppercase tracking-wider mb-3">Image Info</h3>
                                        <div className="grid grid-cols-2 gap-3">
                                            <div className="col-span-2">{renderField('Title', 'title', 'Image Title')}</div>
                                            <div>{renderField('Artist', 'artist', 'Artist')}</div>
                                            <div>{renderField('Creator', 'creator', 'Creator')}</div>
                                        </div>
                                    </div>

                                    <div>
                                        <h3 className="text-[11px] font-mono font-bold text-neutral-400 uppercase tracking-wider mb-3">Content & Legal</h3>
                                        <div className="space-y-3">
                                            {renderField('Description', 'description', 'Description', true)}
                                            {renderField('Comment', 'comment', 'Add a comment...')}
                                            {renderField('Copyright', 'copyright', 'Copyright notice')}
                                        </div>
                                    </div>
                                </div>
                            )}

                            {fileCategory === 'other' && (
                                <div className="space-y-5">
                                    <div>
                                        <h3 className="text-[11px] font-mono font-bold text-neutral-400 uppercase tracking-wider mb-3">General Info</h3>
                                        <div className="grid grid-cols-2 gap-3">
                                            <div className="col-span-2">{renderField('Title', 'title', 'Title')}</div>
                                            <div>{renderField('Author', 'author', 'Author')}</div>
                                            <div>{renderField('Keywords', 'keywords', 'keyword1; keyword2')}</div>
                                            <div className="col-span-2">{renderField('Description', 'description', 'Description', true)}</div>
                                            <div className="col-span-2">{renderField('Comment', 'comment', 'Add a comment...', true)}</div>
                                            <div className="col-span-2">{renderField('Copyright', 'copyright', 'Copyright notice')}</div>
                                        </div>
                                    </div>
                                </div>
                            )}

                            {/* File Info (Read-Only) */}
                            <div className="space-y-3 pt-4 border-t border-[#1c1c1c]">
                                <h3 className="text-[11px] font-mono font-bold text-neutral-400 uppercase tracking-wider">File Info (Read-Only)</h3>
                                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 font-mono text-xs">
                                    {[
                                        { label: 'FILE NAME', val: metadata.fileName || task.file.name },
                                        { label: 'FILE TYPE', val: metadata.fileType || '—' },
                                        { label: 'EXTENSION', val: metadata.fileExt || '—' },
                                        { label: 'MIME TYPE', val: metadata.mimeType || '—' },
                                        { label: 'FILE SIZE', val: metadata.fileSize || '—' },
                                        { label: 'MODIFIED', val: metadata.fileModified || '—' },
                                    ].map(item => (
                                        <div key={item.label} className="bg-[#0f0f0f] border border-[#1c1c1c] rounded px-2.5 py-2 min-w-0">
                                            <div className="text-[9px] text-neutral-500 uppercase tracking-wider">{item.label}</div>
                                            <div className="text-[11px] text-neutral-300 truncate mt-0.5" title={item.val}>{item.val}</div>
                                        </div>
                                    ))}
                                </div>
                            </div>

                            {/* All Tags Section */}
                            <div className="space-y-3 pt-4 border-t border-[#1c1c1c]">
                                <div className="flex flex-col gap-2.5">
                                    <div className="flex items-center justify-between font-mono">
                                        <h3 className="text-[11px] font-bold text-neutral-400 uppercase tracking-wider">
                                            All Metadata ({allTagEntries.length})
                                        </h3>
                                        <button
                                            type="button"
                                            onClick={handleAddTag}
                                            className="text-[10px] font-semibold text-blue-300 bg-blue-500/10 hover:bg-blue-500/20 border border-blue-500/30 px-2.5 py-1 rounded transition-colors"
                                        >
                                            + ADD TAG
                                        </button>
                                    </div>
                                    <input
                                        type="text"
                                        value={tagSearch}
                                        onChange={(e) => setTagSearch(e.target.value)}
                                        placeholder="Filter tags, groups, or values..."
                                        className="w-full bg-[#0d0d0d] border border-[#242424] rounded-md px-3 py-1.5 text-xs font-mono text-neutral-200 placeholder-neutral-600 focus:outline-none focus:border-[#3a3a3a]"
                                    />
                                </div>

                                <div className="space-y-1.5 font-mono">
                                    {visibleTagEntries.length === 0 ? (
                                        <div className="text-center py-4 text-neutral-600 text-xs border border-[#1c1c1c] rounded-md border-dashed">
                                            No matching metadata tags.
                                        </div>
                                    ) : (
                                        visibleTagEntries.map((entry) => {
                                            if (entry.readOnly) {
                                                return (
                                                    <div
                                                        key={entry.key}
                                                        className="flex items-center gap-2 bg-[#0d0d0d] border border-[#181818] rounded px-2.5 py-1.5 text-[11px]"
                                                    >
                                                        <span className="w-20 shrink-0 text-[9px] uppercase tracking-wider text-neutral-600 truncate">
                                                            {entry.group}
                                                        </span>
                                                        <span className="w-1/3 shrink-0 text-neutral-400 truncate" title={entry.key}>
                                                            {entry.key}
                                                        </span>
                                                        <span className="flex-1 text-neutral-500 truncate" title={entry.value}>
                                                            {entry.value}
                                                        </span>
                                                        <span className="text-[9px] text-neutral-700 px-1">RO</span>
                                                    </div>
                                                )
                                            }

                                            return (
                                                <div key={entry.key} className="flex items-center gap-2">
                                                    <div className="w-20 shrink-0 text-[9px] uppercase tracking-wider text-neutral-500 truncate">
                                                        {entry.group}
                                                    </div>
                                                    <input
                                                        type="text"
                                                        value={entry.key}
                                                        onChange={(e) => handleExtendedChange(entry.key, e.target.value, entry.value)}
                                                        className="w-1/3 bg-[#0d0d0d] border border-[#242424] rounded px-2.5 py-1.5 text-[11px] text-neutral-200 focus:outline-none focus:border-[#3a3a3a]"
                                                        placeholder="KEY"
                                                    />
                                                    <input
                                                        type="text"
                                                        value={entry.value}
                                                        onChange={(e) => handleExtendedChange(entry.key, entry.key, e.target.value)}
                                                        className="flex-1 bg-[#0d0d0d] border border-[#242424] rounded px-2.5 py-1.5 text-[11px] text-white focus:outline-none focus:border-[#3a3a3a]"
                                                        placeholder="Value"
                                                    />
                                                    <button
                                                        type="button"
                                                        onClick={() => handleDeleteTag(entry.key)}
                                                        className="p-1.5 rounded text-neutral-500 hover:text-red-400 hover:bg-red-500/10 transition-colors shrink-0"
                                                        title="Remove Tag"
                                                    >
                                                        <X className="w-3.5 h-3.5" />
                                                    </button>
                                                </div>
                                            )
                                        })
                                    )}

                                    {!showAllTags && tagSearch.trim().length === 0 && allTagEntries.length > INITIAL_TAG_LIMIT && (
                                        <button
                                            type="button"
                                            onClick={() => setShowAllTags(true)}
                                            className="w-full py-2 mt-1 rounded bg-[#121212] hover:bg-[#181818] border border-[#242424] text-neutral-400 hover:text-white text-[11px] flex items-center justify-center gap-1.5 transition-colors"
                                        >
                                            <ChevronDown className="w-3.5 h-3.5" />
                                            <span>Show all {allTagEntries.length} tags ({allTagEntries.length - INITIAL_TAG_LIMIT} more)</span>
                                        </button>
                                    )}
                                </div>
                            </div>
                        </>
                    )}
                </div>

                {/* Footer Actions */}
                <div className="px-5 py-3.5 bg-[#0d0d0d] border-t border-[#1f1f1f] flex items-center justify-between gap-3 font-mono">
                    <button
                        type="button"
                        onClick={handleSaveToOriginal}
                        disabled={isSaving || isLoading}
                        className="flex-1 h-10 flex items-center justify-center gap-2 rounded-md border border-[#2a2a2a] hover:border-[#3a3a3a] bg-[#141414] hover:bg-[#1c1c1c] text-neutral-300 hover:text-white transition-colors text-xs font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                        {isSaving && saveMode === 'original' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                        <span>SAVE TO ORIGINAL</span>
                    </button>

                    <button
                        type="button"
                        onClick={handleApplyForConversion}
                        disabled={isSaving || isLoading}
                        className="flex-[1.4] h-10 flex items-center justify-center gap-2 rounded-md bg-blue-600 hover:bg-blue-500 text-white border border-blue-400/30 transition-colors text-xs font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                        <Disc className="w-3.5 h-3.5" />
                        <span>APPLY & STAGE FOR CONVERT</span>
                    </button>
                </div>
            </div>
        </div>
    )
}
