import { memo, useRef, useState, useEffect, useMemo, useCallback } from 'react'
import { describeTag } from './metadataGuide'
import { X, Save, RotateCcw, Disc, Loader2, ChevronDown } from 'lucide-react'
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
    if (READ_ONLY_KEYS.has(key) || /^ICC-header:/i.test(key)) return true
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
                        className="text-[10px] font-mono shift-action px-1.5 py-0.5 rounded transition-none"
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
                        className={`w-full rounded-md px-3 py-2 text-xs text-neutral-100 focus:outline-none transition-none resize-none custom-scrollbar ${
                            readOnly
                                ? 'bg-[#121212] text-neutral-400 cursor-default'
                                : isModified
                                    ? 'bg-blue-500/10 ring-1 ring-blue-500/40'
                                    : 'bg-[#151515] focus:bg-[#1c1c1c]'
                        }`}
                    />
                ) : (
                    <input
                        type="text"
                        value={value}
                        onChange={e => onFieldChange(field, e.target.value)}
                        placeholder={placeholder || original || 'Empty'}
                        readOnly={readOnly}
                        className={`w-full rounded-md px-3 py-2 text-xs text-neutral-100 focus:outline-none transition-none ${
                            readOnly
                                ? 'bg-[#121212] text-neutral-400 cursor-default'
                                : isModified
                                    ? 'bg-blue-500/10 ring-1 ring-blue-500/40'
                                    : 'bg-[#151515] focus:bg-[#1c1c1c]'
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
    const [expanded, setExpanded] = useState<Record<string, boolean>>({})
    const [collapsedResults, setCollapsedResults] = useState<Record<string, boolean>>({})
    const [editingValue, setEditingValue] = useState<string | null>(null)

    const confirmation = useRef<HTMLDialogElement>(null)
    const dirty = useMemo(() => {
        const keys = new Set([...Object.keys(initialMetadata), ...Object.keys(metadata)])
        return [...keys].some(key => (initialMetadata[key] ?? '') !== (metadata[key] ?? '')
            || (key in initialMetadata && !(key in metadata))
            || (key.startsWith('NEW_TAG_') && !(key in initialMetadata) && key in metadata))
    }, [metadata, initialMetadata])

    const revert = () => {
        setMetadata({ ...initialMetadata })
        setTagSearch('')
        setCollapsedResults({})
        setEditingValue(null)
    }

    const handleClose = useCallback(() => {
        if (isSaving || confirmation.current?.open) return
        if (dirty) confirmation.current?.showModal()
        else setEditingTask(null)
    }, [dirty, isSaving, setEditingTask])

    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.key === 'Escape' && !confirmation.current?.open) {
                if (event.target instanceof HTMLInputElement && event.target.hasAttribute('data-tag-key')) {
                    const input = event.target
                    if (input.value.trim() !== input.defaultValue) {
                        event.preventDefault()
                        input.blur()
                        confirmation.current?.showModal()
                        return
                    }
                }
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
        setExpanded({})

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
    }, [task?.id, task?.file.path, task?.metadata])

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
                    ...describeTag(group, name),
                }
            })
        const search = tagSearch.trim().toLowerCase()
        const filtered = search.length === 0
            ? entries
            : entries.filter(e =>
                e.key === editingValue || e.key.toLowerCase().includes(search) ||
                [e.title, e.label, e.hint].some(text => text.toLowerCase().includes(search)) ||
                e.name.toLowerCase().includes(search) ||
                e.value.toLowerCase().includes(search),
            )

        return filtered.sort((a, b) => {
            if (a.readOnly !== b.readOnly) return a.readOnly ? 1 : -1
            const g = a.group.localeCompare(b.group)
            if (g !== 0) return g
            return a.name.localeCompare(b.name)
        })
    }, [metadata, tagSearch, editingValue])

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
        if (metadata.__strip_all !== 'true') {
            for (const key of Object.keys(initialMetadata)) {
                if (!(key in metadata) && !isReadOnlyKey(key) && key !== '__strip_all') clean[key] = ''
            }
        }
        return clean
    }

    const logChanges = (newMetadata: Record<string, string>) => {
        const changes: string[] = []
        const allKeys = Object.keys(newMetadata)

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
            setEditingTask(null)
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
        setEditingTask(null)
    }

    const fileCategory = getFileCategory(task.file.path || task.file.name)

    const handleExtendedChange = (oldKey: string, newKey: string, newValue: string) => {
        if (isReadOnlyKey(oldKey)) return
        const [group, name] = newKey.includes(':') ? newKey.split(':') : ['General', newKey]
        setExpanded(prev => ({ ...prev, [describeTag(group, name).section]: true }))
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
        setTagSearch('')
        setExpanded(prev => ({ ...prev, other: true }))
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

    const groups = new Map<string, typeof allTagEntries>()
    for (const entry of allTagEntries) {
        const entries = groups.get(entry.section) ?? []
        entries.push(entry)
        groups.set(entry.section, entries)
    }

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
                className="bg-[#0c0c0c] rounded-lg w-full max-w-2xl shadow-2xl overflow-hidden flex flex-col max-h-[88vh]"
                onClick={e => e.stopPropagation()}
            >
                {/* Header */}
                <div className="h-11 shrink-0 bg-[#121212] px-4 flex items-center justify-between gap-3 font-mono">
                    <div className="flex items-center gap-2.5 min-w-0">
                        <span className="text-xs font-bold tracking-wider text-neutral-200 shrink-0">METADATA_INSPECTOR</span>
                        <span className="text-neutral-700">/</span>
                        <span className="text-xs text-neutral-400 truncate" title={task.file.name}>{task.file.name}</span>
                        <span className="px-1.5 py-0.5 rounded bg-[#1c1c1c] text-[10px] text-neutral-400 uppercase shrink-0">
                            {fileCategory}
                        </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                        <button
                            type="button"
                            disabled={isLoading || isSaving}
                            onClick={handleStripAllMetadata}
                            title="Clear all editable metadata tags (Privacy Clean)"
                            className={`px-2 py-1 rounded text-[10px] transition-none ${
                                metadata.__strip_all === 'true'
                                    ? 'bg-red-500/20 text-red-300'
                                    : 'bg-[#1c1c1c] hover:bg-[#262626] text-neutral-300'
                            }`}
                        >
                            {metadata.__strip_all === 'true' ? 'STRIP STAGED' : 'STRIP ALL'}
                        </button>
                        <button
                            type="button"
                            onClick={handleClose}
                            aria-label="Close metadata editor"
                            className="p-1.5 rounded hover:bg-[#1f1f1f] text-neutral-400 hover:text-neutral-200 transition-none shrink-0"
                        >
                            <X className="w-4 h-4" />
                        </button>
                    </div>
                </div>

                {/* Scrollable Content */}
                <div
                    inert={isSaving}
                    className="p-5 overflow-y-auto overflow-x-hidden custom-scrollbar flex-1 min-h-0 space-y-6 overscroll-contain"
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
                            <div className="space-y-3 pt-2">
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
                                        <div key={item.label} className="bg-[#141414] rounded px-2.5 py-2 min-w-0">
                                            <div className="text-[9px] text-neutral-500 uppercase tracking-wider">{item.label}</div>
                                            <div className="text-[11px] text-neutral-300 truncate mt-0.5" title={item.val}>{item.val}</div>
                                        </div>
                                    ))}
                                </div>
                            </div>

                            {/* All Tags Section */}
                            <div className="space-y-3 pt-2">
                                <div className="flex flex-col gap-2.5">
                                    <div className="flex items-center justify-between font-mono">
                                        <h3 className="text-[11px] font-bold text-neutral-400 uppercase tracking-wider">
                                            Metadata details ({allTagEntries.length})
                                        </h3>
                                        <button
                                            type="button"
                                            onClick={handleAddTag}
                                            className="text-[10px] font-semibold shift-action px-2.5 py-1 rounded transition-none"
                                        >
                                            + ADD TAG
                                        </button>
                                    </div>
                                    <input
                                        type="text"
                                        value={tagSearch}
                                        onChange={e => { setTagSearch(e.target.value); setCollapsedResults({}) }}
                                        aria-label="Find metadata"
                                        placeholder="Find a detail, like location, color or camera…"
                                        className="w-full bg-[#151515] focus:bg-[#1c1c1c] rounded-md px-3 py-1.5 text-xs font-mono text-neutral-200 placeholder-neutral-600 focus:outline-none"
                                    />
                                </div>

                                <p className="text-xs text-neutral-400 leading-relaxed">
                                    Each detail is called a tag. Its technical name tells apps where to find the value.
                                    You can edit the common fields above without changing these names.
                                </p>
                                <div className="space-y-1.5">
                                    {allTagEntries.length === 0 ? (
                                        <div className="text-center py-4 text-neutral-600 text-xs bg-[#121212] rounded-md">
                                            No matching metadata tags.
                                        </div>
                                    ) : (
                                        Array.from(groups).sort(([a], [b]) => {
                                            const order = ['privacy', 'description', 'camera', 'color', 'media', 'file', 'other']
                                            return order.indexOf(a) - order.indexOf(b)
                                        }).map(([id, entries]) => {
                                            const open = tagSearch.trim() ? !collapsedResults[id] : expanded[id]
                                            return (
                                                <section key={id} className="rounded-lg bg-[#141414]">
                                                    <button type="button" aria-expanded={!!open}
                                                        onClick={() => tagSearch.trim()
                                                            ? setCollapsedResults(prev => ({ ...prev, [id]: open }))
                                                            : setExpanded(prev => ({ ...prev, [id]: !open }))}
                                                        className="flex items-center gap-2 w-full text-left px-3 py-2.5 text-xs text-neutral-200 hover:bg-white/5 rounded-lg">
                                                        <ChevronDown size={14} className={open ? '' : '-rotate-90'} />
                                                        {entries[0].title}
                                                        <span className="ml-auto text-neutral-400 tabular-nums">{entries.length}</span>
                                                    </button>
                                                    {open && <div className="px-3 pb-2">
                                                        <p className="text-xs leading-relaxed text-neutral-400 pb-2">{entries[0].explanation}</p>
                                                        {entries.map(entry => (
                                                            <div key={entry.key} className="py-2 border-t border-white/5">
                                                                <div className="flex items-center gap-2 text-xs text-neutral-200">
                                                                    {entry.label}
                                                                    {entry.readOnly && <span className="text-[10px] text-neutral-400">Read only</span>}
                                                                </div>
                                                                {entry.hint && <p className="mt-1 text-[11px] text-neutral-400">{entry.hint}</p>}
                                                                {entry.readOnly ? (
                                                                    <div className="mt-1 flex flex-wrap gap-x-3 font-mono text-[11px] select-text break-all">
                                                                        <span className="text-neutral-500">{entry.key}</span>
                                                                        <span>{entry.value}</span>
                                                                    </div>
                                                                ) : (
                                                                    <div className="mt-1.5 flex items-center gap-2 font-mono text-[11px]">
                                                                        <input data-tag-key aria-label={entry.label + ' tag name'} defaultValue={entry.key}
                                                                            onBlur={e => {
                                                                                const name = e.currentTarget.value.trim()
                                                                                if (!name || name in metadata || isReadOnlyKey(name)) e.currentTarget.value = entry.key
                                                                                else handleExtendedChange(entry.key, name, entry.value)
                                                                            }}
                                                                            onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }}
                                                                            className="w-2/5 bg-[#1c1c1c] rounded px-2 py-1.5 text-neutral-400" />
                                                                        <input aria-label={entry.label + ' value'} value={entry.value}
                                                                            onFocus={() => setEditingValue(entry.key)}
                                                                            onBlur={() => setEditingValue(null)}
                                                                            onChange={e => handleChange(entry.key, e.target.value)}
                                                                            className="min-w-0 flex-1 bg-[#1c1c1c] rounded px-2 py-1.5 text-white" placeholder="Value" />
                                                                        <button type="button" onClick={() => handleDeleteTag(entry.key)}
                                                                            aria-label={'Remove ' + entry.label} title="Remove tag"
                                                                            className="p-1.5 rounded text-neutral-500 hover:text-red-400"><X size={14} /></button>
                                                                    </div>
                                                                )}
                                                            </div>
                                                        ))}
                                                    </div>}
                                                </section>
                                            )
                                        })
                                    )}
                                </div>
                            </div>
                        </>
                    )}
                </div>

                <dialog ref={confirmation} aria-labelledby="metadata-confirm-title"
                    className="m-auto w-[min(92vw,410px)] rounded-xl bg-[#161616] p-5 text-neutral-200 backdrop:bg-black/65">
                    <h2 id="metadata-confirm-title" className="font-semibold">Save metadata changes?</h2>
                    <p className="mt-2 mb-5 text-sm text-neutral-400 break-words">
                        Save to {task.file.name} or keep the changes for conversion only.
                    </p>
                    <div className="grid grid-cols-2 gap-2 text-xs font-medium">
                        <button type="button" className="rounded-md py-2.5 bg-[#252525] hover:bg-[#303030]"
                            onClick={() => confirmation.current?.close()}>Keep editing</button>
                        <button type="button" className="rounded-md py-2.5 text-red-300 hover:bg-red-500/10"
                            onClick={() => setEditingTask(null)}>Discard changes</button>
                        <button type="button" className="rounded-md py-2.5 bg-[#252525] hover:bg-[#303030]"
                            onClick={() => { confirmation.current?.close(); void handleSaveToOriginal() }}>Save to original</button>
                        <button type="button" className="shift-action rounded-md py-2.5"
                            onClick={handleApplyForConversion}>Stage for conversion</button>
                    </div>
                </dialog>

                {/* Footer Actions */}
                <div className="px-5 py-3.5 bg-[#121212] flex items-center justify-between gap-3 font-mono">
                    <button type="button" onClick={revert} disabled={!dirty || isSaving || isLoading}
                        title="Restore the values from when you opened this editor"
                        className="h-10 px-2 flex items-center gap-1.5 rounded-md text-xs text-neutral-300 enabled:hover:bg-[#242424] disabled:opacity-40">
                        <RotateCcw size={14} /> Revert to default
                    </button>
                    <button
                        type="button"
                        onClick={handleSaveToOriginal}
                        disabled={isSaving || isLoading}
                        className="flex-1 h-10 flex items-center justify-center gap-2 rounded-md bg-[#1a1a1a] hover:bg-[#242424] text-neutral-300 hover:text-white transition-none text-xs font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                        {isSaving && saveMode === 'original' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                        <span>SAVE TO ORIGINAL</span>
                    </button>

                    <button
                        type="button"
                        onClick={handleApplyForConversion}
                        disabled={isSaving || isLoading}
                        className="flex-[1.4] h-10 flex items-center justify-center gap-2 rounded-md shift-action transition-none text-xs font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                        <Disc className="w-3.5 h-3.5" />
                        <span>APPLY & STAGE FOR CONVERT</span>
                    </button>
                </div>
            </div>
        </div>
    )
}
