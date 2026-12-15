import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useShallow } from 'zustand/react/shallow'
import { Loader2, Play, Square, Trash2, Layers } from 'lucide-react'
import FileTools, { BatchActions, ScanInbox, useScanInbox } from './components/FileTools'
import { Files, Shield } from 'lucide-react'
import Header from './components/Header'
import HeroDropZone from './components/HeroDropZone'
import SettingsDrawer from './components/SettingsDrawer'
import SplashScreen from './components/SplashScreen'
import SmartDropdown from './components/SmartDropdown'
import TaskList from './components/TaskList'
import { useAppStore, type Task } from './store/appStore'

const FirstRunModal = lazy(() => import('./components/FirstRunModal'))
const Onboarding = lazy(() => import('./components/Onboarding'))
const LogsPanel = lazy(() => import('./components/LogsPanel'))
const ArchivePanel = lazy(() => import('./components/ArchivePanel'))
const MetadataModal = lazy(() => import('./components/MetadataModal'))
const PdfStudio = lazy(() => import('./components/PdfStudio'))

type ProgressUpdate = { id: string; updates: Partial<Task> }

const FALLBACK_FORMATS: Record<string, string[]> = {
    mp4: ['MP4', 'MKV', 'AVI', 'MOV', 'WEBM', 'GIF', 'MP3', 'WAV', 'AAC', 'FLAC', 'OGG', 'M4A'],
    mkv: ['MP4', 'MKV', 'AVI', 'MOV', 'WEBM', 'GIF', 'MP3', 'WAV', 'AAC', 'FLAC', 'OGG', 'M4A'],
    avi: ['MP4', 'MKV', 'AVI', 'MOV', 'WEBM', 'GIF', 'MP3', 'WAV', 'AAC', 'FLAC', 'OGG', 'M4A'],
    mov: ['MP4', 'MKV', 'AVI', 'MOV', 'WEBM', 'GIF', 'MP3', 'WAV', 'AAC', 'FLAC', 'OGG', 'M4A'],
    webm: ['MP4', 'MKV', 'AVI', 'MOV', 'WEBM', 'GIF', 'MP3', 'WAV', 'AAC', 'FLAC', 'OGG', 'M4A'],
    mp3: ['MP3', 'WAV', 'AAC', 'FLAC', 'OGG', 'M4A'],
    wav: ['MP3', 'WAV', 'AAC', 'FLAC', 'OGG', 'M4A'],
    flac: ['MP3', 'WAV', 'AAC', 'FLAC', 'OGG', 'M4A'],
    aac: ['MP3', 'WAV', 'AAC', 'FLAC', 'OGG', 'M4A'],
    ogg: ['MP3', 'WAV', 'AAC', 'FLAC', 'OGG', 'M4A'],
    m4a: ['MP3', 'WAV', 'AAC', 'FLAC', 'OGG', 'M4A'],
    jpg: ['JPG', 'PNG', 'WEBP', 'GIF', 'BMP', 'TIFF', 'ICO', 'AVIF'],
    jpeg: ['JPG', 'PNG', 'WEBP', 'GIF', 'BMP', 'TIFF', 'ICO', 'AVIF'],
    png: ['JPG', 'PNG', 'WEBP', 'GIF', 'BMP', 'TIFF', 'ICO', 'AVIF'],
    webp: ['JPG', 'PNG', 'WEBP', 'GIF', 'BMP', 'TIFF', 'ICO', 'AVIF'],
    gif: ['JPG', 'PNG', 'WEBP', 'GIF', 'BMP', 'TIFF', 'MP4'],
    bmp: ['JPG', 'PNG', 'WEBP', 'GIF', 'BMP', 'TIFF', 'ICO'],
    tiff: ['JPG', 'PNG', 'WEBP', 'GIF', 'BMP', 'TIFF'],
    tif: ['JPG', 'PNG', 'WEBP', 'GIF', 'BMP', 'TIFF'],
    ico: ['PNG', 'JPG', 'WEBP', 'BMP', 'ICO'],
    avif: ['PNG', 'JPG', 'WEBP', 'AVIF'],
    svg: ['PNG', 'JPG', 'WEBP', 'ICO'],
    pdf: ['DOCX', 'TXT', 'PNG', 'JPG'],
    docx: ['PDF', 'TXT', 'HTML', 'MD', 'ODT', 'RTF', 'EPUB'],
    doc: ['PDF', 'DOCX', 'TXT', 'HTML', 'MD', 'ODT', 'RTF'],
    txt: ['PDF', 'DOCX', 'HTML', 'MD', 'ODT', 'RTF'],
    md: ['PDF', 'DOCX', 'HTML', 'TXT', 'ODT', 'RTF', 'EPUB'],
    html: ['PDF', 'DOCX', 'TXT', 'MD', 'ODT'],
    odt: ['PDF', 'DOCX', 'TXT', 'HTML', 'MD', 'RTF'],
    rtf: ['PDF', 'DOCX', 'TXT', 'HTML', 'MD', 'ODT'],
    epub: ['PDF', 'DOCX', 'TXT', 'HTML', 'MD'],
}

// Cache target format lookups by extension so dropping 100 files doesn't fire 100 redundant IPC calls
const formatLookupCache = new Map<string, Promise<string[]>>()

function lookupTargetFormats(extension: string): Promise<string[]> {
    const ext = extension.toLowerCase()
    const cached = formatLookupCache.get(ext)
    if (cached) return cached

    const request = (async () => {
        try {
            const result = await window.electron?.invoke<string[]>('getTargetFormats', ext)
            if (Array.isArray(result) && result.length > 0) return result
            return FALLBACK_FORMATS[ext] ?? []
        } catch {
            return FALLBACK_FORMATS[ext] ?? []
        }
    })()

    formatLookupCache.set(ext, request)
    return request
}

const outputCategory = (format: string): 'video' | 'audio' | 'image' | 'doc' => {
    if (['mp4', 'mkv', 'avi', 'mov', 'webm', 'wmv', 'flv'].includes(format)) return 'video'
    if (['mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a'].includes(format)) return 'audio'
    if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'tiff', 'tif', 'ico', 'avif'].includes(format)) return 'image'
    return 'doc'
}

function App() {
    const {
        tasks,
        addTasks,
        updateTask,
        updateTasks,
        removeTask,
        clearCompleted,
        addLog,
        addToArchive,
        removeAllTasks,
        hasCompletedOnboarding,
        editingTaskId,
        setEditingTask,
        setOutputPath,
        qualityPreset,
        setQualityPreset,
        isSettingsOpen,
    } = useAppStore(useShallow(state => ({
        tasks: state.tasks,
        addTasks: state.addTasks,
        updateTask: state.updateTask,
        updateTasks: state.updateTasks,
        removeTask: state.removeTask,
        clearCompleted: state.clearCompleted,
        addLog: state.addLog,
        addToArchive: state.addToArchive,
        removeAllTasks: state.removeAllTasks,
        hasCompletedOnboarding: state.hasCompletedOnboarding,
        editingTaskId: state.editingTaskId,
        setEditingTask: state.setEditingTask,
        setOutputPath: state.setOutputPath,
        qualityPreset: state.qualityPreset,
        setQualityPreset: state.setQualityPreset,
        isSettingsOpen: state.isSettingsOpen,
    })))

    const [missingDeps, setMissingDeps] = useState<string[]>([])
    const [showFirstRun, setShowFirstRun] = useState(false)
    const [isConverting, setIsConverting] = useState(false)
    const [isPaused, setIsPaused] = useState(false)
    const [showQuitConfirm, setShowQuitConfirm] = useState(false)
    const [checkingDependencies, setCheckingDependencies] = useState(true)
    const [batchFormat, setBatchFormat] = useState('Select')
    const [showSplash, setShowSplash] = useState(false)
    const [splashReady, setSplashReady] = useState(true)
    const [pdfStudioPath, setPdfStudioPath] = useState<string | null>(null)
    const [splashKey, setSplashKey] = useState(0)
    const [onboardingKey, setOnboardingKey] = useState(0)

    const shouldStop = useRef(false)
    const conversionRunning = useRef(false)
    const activeTaskIds = useRef<Set<string>>(new Set())
    const pausedRef = useRef(false)
    const pauseResolver = useRef<(() => void) | null>(null)
    const activeBatchIds = useRef<Set<string>>(new Set())
    const pendingProgress = useRef<Map<string, ProgressUpdate>>(new Map())
    const progressFrame = useRef<number | null>(null)

    const queueStats = useMemo(() => tasks.reduce(
        (stats, task) => {
            stats[task.status] += 1
            stats.totalBytes += task.originalSize || 0
            if ((task.status === 'ready' || task.status === 'error') && task.availableFormats?.includes(task.targetFormat)) {
                stats.configured += 1
            }
            return stats
        },
        { ready: 0, converting: 0, done: 0, error: 0, configured: 0, totalBytes: 0 },
    ), [tasks])

    const overallProgress = useMemo(() => {
        if (!isConverting && !isPaused) return 0
        const activeTasks = tasks.filter(task => activeBatchIds.current.has(task.id))
        if (activeTasks.length === 0) return 0
        const total = activeTasks.reduce((sum, task) => sum + (task.status === 'done' ? 100 : task.progress), 0)
        return Math.round(total / activeTasks.length)
    }, [tasks, isConverting, isPaused])

    const batchOptions = useMemo(() => {
        const pending = tasks.filter(task => task.status === 'ready' || task.status === 'error')
        if (pending.length < 2) return []

        let common = pending[0].availableFormats ?? []
        for (let index = 1; index < pending.length; index += 1) {
            const formats = pending[index].availableFormats ?? []
            common = common.filter(format => formats.includes(format))
        }
        return common
    }, [tasks])

    useEffect(() => {
        const scale = useAppStore.getState().uiScale
        window.electron?.send?.('toMain', { type: 'setZoom', scale })

        let cancelled = false
        const checkDependencies = async () => {
            try {
                const missing = await window.electron?.invoke<string[]>('getMissingDependencies')
                if (cancelled || !Array.isArray(missing)) return
                setMissingDeps(missing)
                setShowFirstRun(missing.length > 0)
            } catch (error) {
                console.error('Failed to check dependencies:', error)
            } finally {
                if (!cancelled) setCheckingDependencies(false)
            }
        }
        void checkDependencies()
        return () => { cancelled = true }
    }, [])

    useEffect(() => {
        let cancelled = false
        const initializeDirectories = async () => {
            try {
                const status = await window.electron?.invoke<{ first_run: boolean; recreated: boolean; paths: string[] }>('initializeOutputDirectories')
                if (cancelled || !status?.paths || status.paths.length < 4) return

                const categories = ['video', 'audio', 'image', 'doc'] as const
                categories.forEach((category, index) => {
                    if (!useAppStore.getState().outputPaths[category].trim()) setOutputPath(category, status.paths[index])
                })

                if (status.first_run) {
                    addLog('Default Converted Files output folders created.')
                } else if (status.recreated) {
                    addLog('Missing Converted Files output folders were recreated.')
                }
            } catch (error) {
                console.error('Failed to initialize output directories:', error)
            }
        }
        void initializeDirectories()
        return () => { cancelled = true }
    }, [setOutputPath, addLog])

    useEffect(() => {
        if (!window.electron?.receive) return

        const flushProgress = () => {
            const updates = Array.from(pendingProgress.current.values()).filter(update => activeTaskIds.current.has(update.id))
            pendingProgress.current.clear()
            progressFrame.current = null
            updateTasks(updates)
        }
        const handler = (data: { type?: string; taskId?: string; percent?: number; status?: Task['status'] }) => {
            if (data.type !== 'conversionProgress' || !data.taskId || !activeTaskIds.current.has(data.taskId)) return
            pendingProgress.current.set(data.taskId, {
                id: data.taskId,
                updates: {
                    progress: typeof data.percent === 'number' ? data.percent : 0,
                    status: data.status || 'converting',
                },
            })
            if (progressFrame.current === null) progressFrame.current = requestAnimationFrame(flushProgress)
        }

        window.electron.receive('fromMain', handler)
        return () => {
            window.electron?.removeListener?.('fromMain', handler)
            if (progressFrame.current !== null) cancelAnimationFrame(progressFrame.current)
            pendingProgress.current.clear()
        }
    }, [updateTasks])

    const [scanMode, setScanMode] = useState(false)
    const inbox = useScanInbox()
    const handleFileDrop = useCallback(async (files: FileList) => {
        if (scanMode) {
            inbox.enqueue(Array.from(files, file => window.electron?.getPathForFile?.(file) || (file as File & {path?:string}).path || file.name))
            return
        }
        const existingPaths = new Set(useAppStore.getState().tasks.map(task => task.file.path))
        const incoming = Array.from(files).map(file => {
            const path = window.electron?.getPathForFile?.(file) || (file as File & { path?: string }).path || file.name
            return { file, path }
        }).filter(item => {
            if (existingPaths.has(item.path)) return false
            existingPaths.add(item.path)
            return true
        })

        if (incoming.length === 0) {
            addLog('No new files added — duplicate paths were skipped')
            return
        }

        const newTasks: Task[] = incoming.map(({ file, path }) => {
            const ext = file.name.split('.').pop()?.toLowerCase() || ''
            return {
                id: crypto.randomUUID(),
                file: { name: file.name, path, browserFile: file instanceof File ? file : undefined },
                status: 'ready',
                progress: 0,
                targetFormat: 'Select',
                originalSize: Number(file.size) || 0,
                availableFormats: FALLBACK_FORMATS[ext],
            }
        })

        addTasks(newTasks)
        addLog(`Added ${newTasks.length} file${newTasks.length === 1 ? '' : 's'} to the queue`)

        const enriched = await Promise.all(newTasks.map(async (task, index): Promise<ProgressUpdate> => {
            const extension = task.file.name.split('.').pop()?.toLowerCase() || ''
            const sourceFile = incoming[index].file
            const updates: Partial<Task> = {}

            const [formatsResult, sizeResult] = await Promise.allSettled([
                lookupTargetFormats(extension),
                task.file.path !== task.file.name && !task.originalSize
                    ? window.electron?.invoke<number>('getFileSize', task.file.path)
                    : Promise.resolve(Number(sourceFile.size) || 0),
            ])

            if (formatsResult.status === 'fulfilled' && Array.isArray(formatsResult.value)) {
                updates.availableFormats = formatsResult.value
            } else {
                updates.availableFormats = FALLBACK_FORMATS[extension] ?? []
                if (!updates.availableFormats.length) {
                    updates.error = 'Could not load conversion formats. Remove this file and add it again to retry.'
                }
            }
            if (sizeResult.status === 'fulfilled' && typeof sizeResult.value === 'number') {
                updates.originalSize = sizeResult.value
            }
            return { id: task.id, updates }
        }))

        updateTasks(enriched)
    }, [addLog, addTasks, updateTasks, scanMode, inbox.enqueue])

    const dropHandler = useRef(handleFileDrop)
    useLayoutEffect(() => { dropHandler.current = handleFileDrop }, [handleFileDrop])

    useEffect(() => {
        if (!('__TAURI_INTERNALS__' in window)) return
        let cancelled = false
        let unlisten: (() => void) | null = null
        const setupDropListener = async () => {
            unlisten = await getCurrentWindow().onDragDropEvent(event => {
                if (event.payload.type !== 'drop') return
                if (document.querySelector('dialog.file-tools[open]')) {
                    window.dispatchEvent(new CustomEvent('shift-tools-drop', {detail:event.payload.paths}))
                    return
                }
                const mockFiles = event.payload.paths.map(path => ({
                    name: path.split('/').pop()?.split('\\').pop() || path,
                    path,
                    size: 0,
                }))
                void dropHandler.current(mockFiles as unknown as FileList)
            })
            if (cancelled) unlisten()
        }
        void setupDropListener().catch(error => console.error('Failed to register file drop:', error))
        return () => { cancelled = true; unlisten?.() }
    }, [])

    const handleFormatChange = useCallback((id: string, format: string) => {
        const task = useAppStore.getState().tasks.find(task => task.id === id)
        if (task?.availableFormats?.includes(format)) updateTask(id, { targetFormat: format })
    }, [updateTask])

    const handleBatchFormat = useCallback((format: string) => {
        setBatchFormat(format)
        const updates = useAppStore.getState().tasks
            .filter(task => (task.status === 'ready' || task.status === 'error') && task.availableFormats?.includes(format))
            .map(task => ({ id: task.id, updates: { targetFormat: format } }))
        updateTasks(updates)
    }, [updateTasks])

    const handlePauseOrQuit = () => {
        if (isPaused) {
            setShowQuitConfirm(true)
            return
        }
        setIsPaused(true)
        pausedRef.current = true
        addLog('Queue paused — the current file will finish')
    }

    const replayOnboarding = useCallback(() => {
        useAppStore.setState({ isSettingsOpen: false, hasCompletedOnboarding: true })
        window.setTimeout(() => {
            setOnboardingKey(key => key + 1)
            useAppStore.setState({ hasCompletedOnboarding: false })
        }, 100)
    }, [])

    const replaySplash = useCallback(() => {
        setSplashKey(key => key + 1)
        setSplashReady(false)
        setShowSplash(true)
        window.setTimeout(() => setSplashReady(true), 500)
    }, [])

    const handleRemoveTask = useCallback((id: string) => {
        if (activeTaskIds.current.has(id)) {
            void window.electron?.invoke('cancelConversion', id)
            activeTaskIds.current.delete(id)
        }
        removeTask(id)
    }, [removeTask])

    const handleQuitConfirm = async () => {
        const { autoSaveLogs, logs } = useAppStore.getState()
        if (autoSaveLogs && logs.length > 0) {
            await window.electron?.invoke('saveSilent', { type: 'logs', content: logs.join('\n') })
        }
        shouldStop.current = true
        setIsPaused(false)
        pausedRef.current = false
        setShowQuitConfirm(false)
        for (const id of Array.from(activeTaskIds.current)) {
            void window.electron?.invoke('cancelConversion', id)
        }
        activeTaskIds.current.clear()
        useAppStore.getState().tasks.filter(task => task.status !== 'done').forEach(task => removeTask(task.id))
        pauseResolver.current?.()
    }

    const handleResume = () => {
        setIsPaused(false)
        pausedRef.current = false
        addLog('Conversion resumed')
        pauseResolver.current?.()
        pauseResolver.current = null
    }

    const handleConvertAll = async () => {
        const tasksToConvert = useAppStore.getState().tasks.filter(
            task => (task.status === 'ready' || task.status === 'error') && !!task.availableFormats?.includes(task.targetFormat),
        )
        if (tasksToConvert.length === 0 || conversionRunning.current) return
        conversionRunning.current = true

        const sessionId = crypto.randomUUID()
        activeBatchIds.current = new Set(tasksToConvert.map(task => task.id))
        setIsConverting(true)
        setIsPaused(false)
        pausedRef.current = false
        shouldStop.current = false
        addLog(`Starting ${tasksToConvert.length}-file conversion`)

        const currentOutputPaths = useAppStore.getState().outputPaths
        const currentGpuPreference = useAppStore.getState().gpuPreference
        const currentQualityPreset = useAppStore.getState().qualityPreset

        // Use up to 3 concurrent workers for non-video tasks (images/docs/audio),
        // or 1 worker if any task in the batch is a heavy video encode.
        const hasVideoTask = tasksToConvert.some(t => outputCategory(t.targetFormat.toLowerCase()) === 'video')
        const concurrency = hasVideoTask ? 1 : Math.min(3, tasksToConvert.length)
        let cursor = 0

        const runWorker = async () => {
            while (cursor < tasksToConvert.length) {
                const index = cursor
                cursor += 1

                const task = useAppStore.getState().tasks.find(item => item.id === tasksToConvert[index].id)
                if (!task) continue
                if (shouldStop.current) break
                if (pausedRef.current) {
                    await new Promise<void>(resolve => { pauseResolver.current = resolve })
                    if (shouldStop.current) break
                }

                activeTaskIds.current.add(task.id)
                updateTask(task.id, { status: 'converting', progress: 0, error: undefined })
                const format = task.targetFormat.toLowerCase()
                const type = outputCategory(format)
                let outputDir = currentOutputPaths[type]

                if (!outputDir.trim()) {
                    const lastSlash = Math.max(task.file.path.lastIndexOf('/'), task.file.path.lastIndexOf('\\'))
                    const sourceDir = lastSlash > 0 ? task.file.path.substring(0, lastSlash) : '.'
                    const typeFolder = { video: 'Videos', audio: 'Audio', image: 'Images', doc: 'Documents' }[type]
                    const separator = task.file.path.includes('\\') ? '\\' : '/'
                    outputDir = `${sourceDir}${separator}Converted Files${separator}${typeFolder}`
                }

                try {
                    const result = await window.electron.invoke('startConversion', {
                        taskId: task.id,
                        inputPath: task.file.path,
                        targetFormat: task.targetFormat,
                        outputDir,
                        metadata: task.metadata,
                        gpuPreference: currentGpuPreference,
                        qualityPreset: currentQualityPreset,
                    }) as { success: boolean; error?: string; outputPath?: string; outputSize?: number }
                    activeTaskIds.current.delete(task.id)
                    pendingProgress.current.delete(task.id)

                    if (shouldStop.current) break

                    if (!result.success) {
                        updateTask(task.id, { status: 'error', progress: 0, error: result.error || 'Conversion failed' })
                        addLog(`ERROR: ${task.file.name} — ${result.error || 'Conversion failed'}`)
                        continue
                    }

                    updateTask(task.id, {
                        status: 'done',
                        progress: 100,
                        outputPath: result.outputPath,
                        convertedSize: result.outputSize,
                    })

                    addToArchive({
                        id: crypto.randomUUID(),
                        name: task.file.name,
                        format: task.targetFormat,
                        timestamp: Date.now(),
                        outputPath: result.outputPath || '',
                        type,
                        sessionId,
                        batchIndex: index + 1,
                        batchTotal: tasksToConvert.length,
                    })
                    addLog(`SUCCESS: ${task.file.name}`)
                } catch (error) {
                    activeTaskIds.current.delete(task.id)
                    pendingProgress.current.delete(task.id)
                    if (shouldStop.current) break
                    const message = error instanceof Error ? error.message : String(error)
                    updateTask(task.id, { status: 'error', progress: 0, error: message })
                    addLog(`ERROR: ${task.file.name} — ${message}`)
                }
            }
        }

        await Promise.all(Array.from({ length: concurrency }, () => runWorker()))

        if (shouldStop.current) {
            addLog('Batch conversion stopped')
            const converting = useAppStore.getState().tasks
                .filter(task => task.status === 'converting')
                .map(task => ({ id: task.id, updates: { status: 'ready' as const, progress: 0 } }))
            updateTasks(converting)
        } else {
            addLog('Batch conversion complete')
            const state = useAppStore.getState()
            if (state.autoSaveLogs && state.logs.length > 0) {
                void window.electron.invoke('saveSilent', { type: 'logs', content: state.logs.join('\n') })
                    .then(result => addLog(result?.success ? `Logs saved: ${result.path}` : `Could not save logs: ${result?.error || 'Unknown error'}`))
                    .catch(error => console.error(error))
            }
            if (state.autoSaveArchive && state.archive.length > 0) {
                const content = state.archive.map(entry => `[${new Date(entry.timestamp).toLocaleString()}] ${entry.name} -> ${entry.format} (${entry.outputPath})`).join('\n')
                void window.electron.invoke('saveSilent', { type: 'archive', content })
                    .then(result => addLog(result?.success ? `Archive saved: ${result.path}` : `Could not save archive: ${result?.error || 'Unknown error'}`))
                    .catch(error => addLog(`Could not save archive: ${String(error)}`))
            }
        }

        conversionRunning.current = false
        setIsConverting(false)
        setIsPaused(false)
        setShowQuitConfirm(false)
        pauseResolver.current = null
    }

    useEffect(() => {
        const onOpenPdf = (event: Event) => {
            const path = (event as CustomEvent<string>).detail
            if (typeof path === 'string' && path) setPdfStudioPath(path)
        }
        window.addEventListener('shift-pdf-studio', onOpenPdf)
        return () => window.removeEventListener('shift-pdf-studio', onOpenPdf)
    }, [])

    const canConvert = queueStats.configured > 0 && (!isConverting || isPaused)

    return (
        <div className="h-full min-h-0 bg-black text-white flex flex-col select-none overflow-hidden font-sans">
            <Header />

            {pdfStudioPath ? (
                <Suspense fallback={null}>
                    <PdfStudio path={pdfStudioPath} onBack={() => setPdfStudioPath(null)} />
                </Suspense>
            ) : (
                <div className={`app-workspace ${tasks.length ? 'has-queue' : ''}`}>
                {tasks.length ? <HeroDropZone onFileDrop={handleFileDrop} compact /> : (
                    <div className="m-auto w-full max-w-[760px] shrink-0">
                        <div role="group" aria-label="File mode" className="mx-auto mb-4 flex w-fit gap-0.5 rounded-md bg-[#161616] p-0.5">
                            {[false,true].map(scan => (
                                <button key={String(scan)} aria-pressed={scanMode===scan}
                                    disabled={!scan && !!inbox.next}
                                    title={!scan && inbox.next ? 'Waiting for scans to finish' : undefined}
                                    onClick={()=>setScanMode(scan)}
                                    className={`flex items-center justify-center gap-1.5 rounded px-3 py-1.5 text-xs disabled:opacity-50 ${scanMode===scan ? 'bg-[#262626] text-white':'text-neutral-400 hover:text-white'}`}>
                                    {scan ? <Shield size={13}/> : <Files size={13}/>}
                                    {scan ? 'Scan' : 'Normal'}
                                </button>
                            ))}
                        </div>
                        <HeroDropZone onFileDrop={handleFileDrop} scanning={scanMode}/>
                        <p className={`mt-3 text-center text-xs text-neutral-400 leading-relaxed ${scanMode ? '' : 'invisible'}`}>
                            No software that processes untrusted files is completely immune to vulnerabilities.
                        </p>
                        {scanMode && <ScanInbox inbox={inbox}/>}
                    </div>
                )}
                <FileTools />

                {tasks.length > 0 && (
                    <section
                        className="flex-1 min-h-0 flex flex-col rounded-md bg-[#0a0a0a] overflow-hidden font-mono"
                        aria-label="Conversion queue"
                    >
                        <div className="queue-heading flex flex-wrap items-center justify-between gap-3 px-3.5 py-2 bg-[#111] shrink-0">
                            <div className="flex items-center gap-3">
                                <div className="flex items-center gap-2">
                                    <Layers className="w-3.5 h-3.5 text-blue-400" />
                                    <span className="font-bold tracking-wider text-neutral-200 text-xs text-nowrap">
                                        Conversion queue
                                    </span>
                                    <span className="bg-[#1a1a1a] px-2 py-0.5 rounded text-[10px] text-neutral-400 tabular-nums text-nowrap">
                                        {tasks.length} {tasks.length === 1 ? 'FILE' : 'FILES'}
                                    </span>
                                </div>

                                <div className="h-3.5 w-px bg-[#222] hidden sm:block" />

                                <span className="text-[10px] text-neutral-500 hidden sm:inline tabular-nums">
                                    {queueStats.configured}/{tasks.length} CONFIGURED
                                </span>
                            </div>

                            <div className="flex items-center gap-2">
                                <div
                                    className="hidden md:flex items-center bg-[#181818] rounded p-0.5 text-[10px]"
                                    title="Output Quality / Size Preset"
                                >
                                    {(['high', 'balanced', 'compact'] as const).map((preset) => (
                                        <button
                                            key={preset}
                                            type="button"
                                            onClick={() => setQualityPreset(preset)}
                                            className={`px-2 py-0.5 rounded uppercase transition-colors ${
                                                qualityPreset === preset
                                                    ? 'bg-[#2a2a2a] text-neutral-200'
                                                    : 'text-neutral-500 hover:text-neutral-300'
                                            }`}
                                        >
                                            {preset}
                                        </button>
                                    ))}
                                </div>

                                {batchOptions.length > 0 && (
                                    <div className="flex items-center gap-2">
                                        <span className="text-[11px] text-neutral-400 whitespace-nowrap">
                                            Convert all to:
                                        </span>
                                        <SmartDropdown
                                            value={batchFormat}
                                            options={batchOptions}
                                            onChange={handleBatchFormat}
                                            align="right"
                                            placeholderText="BATCH FMT"
                                        />
                                        <div className="h-3.5 w-px bg-[#222]" />
                                    </div>
                                )}

                                {queueStats.done > 0 && (
                                    <button
                                        type="button"
                                        onClick={clearCompleted}
                                        className="h-7 px-2.5 rounded bg-[#1a1a1a] hover:bg-[#242424] text-[10px] text-neutral-300 hover:text-white flex items-center gap-1.5 transition-none"
                                        aria-label="Clear completed files"
                                        title="Clear Completed"
                                    >
                                        <Trash2 className="w-3 h-3" />
                                        <span className="hidden md:inline">CLEAR DONE</span>
                                    </button>
                                )}

                                <button
                                    type="button"
                                    onClick={removeAllTasks}
                                    disabled={isConverting}
                                    title={isConverting ? 'Cannot clear during active conversion' : 'Clear all queued files'}
                                    className={`h-7 px-2.5 rounded flex items-center gap-1.5 text-[10px] font-medium transition-none ${
                                        isConverting
                                            ? 'bg-[#141414] text-neutral-600 cursor-not-allowed'
                                            : 'bg-[#1a1a1a] hover:bg-red-500/15 text-neutral-400 hover:text-red-400'
                                    }`}
                                >
                                    <Trash2 className="w-3 h-3" />
                                    <span>CLEAR ALL</span>
                                </button>
                            </div>
                        </div>

                        {tasks.length>1 && <BatchActions paths={tasks.map(t=>t.file.path)} />}
                        <TaskList
                            tasks={tasks}
                            onRemove={handleRemoveTask}
                            onFormatChange={handleFormatChange}
                            onEditMetadata={setEditingTask}
                        />
                    </section>
                )}

                {(isConverting || isPaused || tasks.some(t => t.availableFormats?.length)) && (
                    <div className="conversion-footer flex items-center gap-2 h-11 shrink-0 relative z-10 font-mono">
                        <button
                            type="button"
                            onClick={isPaused ? handleResume : handleConvertAll}
                            disabled={!canConvert || (isConverting && !isPaused)}
                            className={`h-full flex-1 rounded-md font-semibold text-xs tracking-wider uppercase flex items-center justify-center gap-2 transition-all relative overflow-hidden ${
                                queueStats.configured > 0 || isConverting
                                    ? tasks.length > 1 && isConverting
                                        ? 'bg-[#0d1322] text-white border border-blue-500/40'
                                        : 'bg-blue-600 hover:bg-blue-500 text-white border border-blue-400/30 shadow-[0_0_20px_rgba(37,99,235,0.2)]'
                                    : 'bg-[#111] text-neutral-500 cursor-not-allowed'
                            }`}
                        >
                            {isConverting || isPaused ? (
                                <>
                                    {tasks.length > 1 && !isPaused && (
                                        <div
                                            className="absolute inset-y-0 left-0 bg-blue-600/80 transition-[width] duration-100 ease-linear"
                                            style={{ width: `${overallProgress}%` }}
                                        />
                                    )}
                                    <span className="relative z-10 flex items-center gap-2">
                                        {!isPaused && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                                        {tasks.length > 1
                                            ? isPaused
                                                ? 'RESUME CONVERSION'
                                                : `CONVERTING BATCH... ${overallProgress}%`
                                            : isPaused
                                                ? 'RESUME'
                                                : 'CONVERTING...'}
                                    </span>
                                </>
                            ) : (
                                <div className="relative z-10 flex items-center gap-2">
                                    <Play className="w-3.5 h-3.5 fill-current" />
                                    <span>
                                        {queueStats.configured === 0
                                            ? 'Choose an output format to convert'
                                            : tasks.length > 1
                                                ? `CONVERT ${queueStats.configured} ${queueStats.configured === 1 ? 'FILE' : 'FILES'}`
                                                : `CONVERT TO ${tasks.find(t => t.availableFormats?.includes(t.targetFormat))?.targetFormat || ''}`}
                                    </span>
                                </div>
                            )}
                        </button>

                        <AnimatePresence>
                            {(isConverting || isPaused) && (
                                <motion.button
                                    initial={{ width: 0, opacity: 0, marginLeft: 0 }}
                                    animate={{ width: 'auto', opacity: 1, marginLeft: 8 }}
                                    exit={{ width: 0, opacity: 0, marginLeft: 0 }}
                                    transition={{ duration: 0.14 }}
                                    onClick={handlePauseOrQuit}
                                    className={`h-full border rounded-md flex items-center justify-center whitespace-nowrap overflow-hidden transition-colors px-4 text-xs font-semibold tracking-wider uppercase ${
                                        isPaused
                                            ? 'bg-red-600 hover:bg-red-500 text-white border-red-500'
                                            : 'bg-red-500/10 hover:bg-red-500/20 border-red-500/40 text-red-400'
                                    }`}
                                >
                                    <Square className="w-3.5 h-3.5 fill-current" />
                                    <span className="ml-2 hidden sm:inline">{isPaused ? 'END BATCH' : 'PAUSE QUEUE'}</span>
                                </motion.button>
                            )}
                        </AnimatePresence>
                    </div>
                )}

                <AnimatePresence>
                    {showQuitConfirm && (
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            className="fixed inset-0 bg-black/75 z-50 flex items-center justify-center font-mono p-4"
                        >
                            <motion.div
                                initial={{ scale: 0.96, opacity: 0 }}
                                animate={{ scale: 1, opacity: 1 }}
                                exit={{ scale: 0.96, opacity: 0 }}
                                transition={{ duration: 0.14 }}
                                className="bg-[#121212] rounded-lg p-5 shadow-2xl max-w-sm w-full"
                            >
                                <h3 className="text-sm font-bold text-white mb-2 tracking-wider uppercase">End this batch?</h3>
                                <p className="text-neutral-400 text-xs mb-5 leading-relaxed">
                                    The current file will finish safely. All other files will be removed from the queue; completed outputs stay on disk.
                                </p>
                                <div className="flex items-center gap-2.5">
                                    <button
                                        onClick={() => setShowQuitConfirm(false)}
                                        className="flex-1 px-4 py-2 rounded bg-[#1c1c1c] text-neutral-200 hover:bg-[#262626] font-medium text-xs transition-none"
                                    >
                                        CANCEL
                                    </button>
                                    <button
                                        onClick={handleQuitConfirm}
                                        className="flex-1 px-4 py-2 rounded bg-red-600 text-white hover:bg-red-500 font-medium text-xs transition-colors"
                                    >
                                        QUIT BATCH
                                    </button>
                                </div>
                            </motion.div>
                        </motion.div>
                    )}
                </AnimatePresence>
                </div>
            )}

            <SettingsDrawer
                onReplayOnboarding={replayOnboarding}
                onReplaySplash={replaySplash}
            />

            {!showSplash && !isSettingsOpen && !pdfStudioPath && (
                <div className="fixed top-12 right-5 z-[9998] flex items-center gap-2 pointer-events-auto select-none">
                    <button
                        type="button"
                        onClick={replayOnboarding}
                        className="px-2.5 py-1 text-[11px] font-mono bg-[#141414]/90 hover:bg-[#202020] text-neutral-400 hover:text-white rounded shadow-lg transition-none flex items-center gap-1.5"
                        title="Replay Onboarding Tour"
                    >
                        <span>▶ Replay Onboarding</span>
                    </button>
                    <button
                        type="button"
                        onClick={replaySplash}
                        className="px-2.5 py-1 text-[11px] font-mono bg-[#141414]/90 hover:bg-[#202020] text-neutral-400 hover:text-white rounded shadow-lg transition-none flex items-center gap-1.5"
                        title="Replay Splash Screen"
                    >
                        <span>▶ Replay Splash</span>
                    </button>
                </div>
            )}

            <AnimatePresence>
                {showSplash && (
                    <SplashScreen
                        key={`splash-${splashKey}`}
                        appReady={splashReady}
                        onComplete={() => setShowSplash(false)}
                    />
                )}
            </AnimatePresence>

            <Suspense fallback={null}>
                <ArchivePanel />
                <LogsPanel />
                <AnimatePresence>
                    {editingTaskId && <MetadataModal />}
                </AnimatePresence>
                {showFirstRun && (
                    <FirstRunModal missingDeps={missingDeps} onDismiss={() => setShowFirstRun(false)} />
                )}

                {!checkingDependencies && !hasCompletedOnboarding && !showFirstRun && (
                    <Onboarding key={onboardingKey} onComplete={() => useAppStore.getState().completeOnboarding()} />
                )}
            </Suspense>

        </div>
    )
}

export default App
