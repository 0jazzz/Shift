import { useState, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { invoke } from '@tauri-apps/api/core'
import {
    X,
    Folder,
    Settings,
    HardDrive,
    Download,
    Check,
    AlertTriangle,
    RefreshCw,
    Monitor,
    ChevronDown,
    Archive,
    ScrollText,
    Film,
    Music,
    Image as ImageIcon,
    FileText,
    Play,
} from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '../store/appStore'

function Section({
    label,
    icon: Icon,
    children,
    tooltip,
    id,
}: {
    label: string
    icon: React.ComponentType<{ className?: string }>
    children: React.ReactNode
    tooltip: string
    id?: string
}) {
    return (
        <div id={id} className="p-4 bg-[#0c0c0c]">
            <PortalTooltip text={tooltip} placement="right">
                <div className="flex items-center gap-2 text-neutral-500 mb-4 w-max cursor-help">
                    <Icon className="w-3.5 h-3.5" />
                    <span>{label}</span>
                </div>
            </PortalTooltip>
            {children}
        </div>
    )
}

function PortalTooltip({
    text,
    children,
    placement = 'top',
    xOffset = 0,
}: {
    text: string
    children: React.ReactNode
    placement?: 'top' | 'right'
    xOffset?: number
}) {
    const [show, setShow] = useState(false)
    const [pos, setPos] = useState({ top: 0, left: 0 })
    const triggerRef = useRef<HTMLDivElement>(null)

    const handleMouseEnter = () => {
        if (triggerRef.current) {
            const rect = triggerRef.current.getBoundingClientRect()
            if (placement === 'right') {
                setPos({
                    top: rect.top + rect.height / 2,
                    left: rect.right + 12 + xOffset,
                })
            } else {
                setPos({
                    top: rect.top - 8,
                    left: rect.left + rect.width / 2 + xOffset,
                })
            }
            setShow(true)
        }
    }

    return (
        <>
            <div
                ref={triggerRef}
                onMouseEnter={handleMouseEnter}
                onMouseLeave={() => setShow(false)}
                className="w-max"
            >
                {children}
            </div>
            {show &&
                createPortal(
                    <div
                        style={{
                            top: pos.top,
                            left: pos.left,
                            position: 'fixed',
                            zIndex: 9999,
                            transform: placement === 'right' ? 'translateY(-50%)' : 'translate(-50%, -100%)',
                        }}
                        className="pointer-events-none"
                    >
                        <div
                            className={`
                        bg-[#222] border border-[#333] text-neutral-300 text-[10px] rounded px-2 py-1.5 shadow-xl
                        ${placement === 'right' ? 'w-max max-w-[240px] leading-tight' : 'whitespace-nowrap'}
                    `}
                        >
                            {text}
                            <div
                                className={`
                                absolute w-0 h-0 border-4 border-transparent
                                ${
                                    placement === 'right'
                                        ? 'right-full top-1/2 -translate-y-1/2 border-r-[#222] -mr-px'
                                        : 'top-full left-1/2 -translate-x-1/2 border-t-[#222] -mt-px'
                                }
                            `}
                            />
                        </div>
                    </div>,
                    document.body
                )}
        </>
    )
}

interface DependencyStatus {
    name: string
    found: boolean
    version: string | null
}

interface GpuInfo {
    name: string
    vendor: string
}

const OUTPUT_TYPE_ICONS: Record<
    'video' | 'audio' | 'image' | 'doc',
    React.ComponentType<{ className?: string }>
> = {
    video: Film,
    audio: Music,
    image: ImageIcon,
    doc: FileText,
}

interface SettingsDrawerProps {
    onReplayOnboarding?: () => void
    onReplaySplash?: () => void
}

export default function SettingsDrawer({ onReplayOnboarding, onReplaySplash }: SettingsDrawerProps) {
    const {
        isSettingsOpen,
        toggleSettings,
        setOutputPath,
        gpuPreference,
        setGpuPreference,
        autoSaveArchive,
        toggleAutoSaveArchive,
        autoSaveLogs,
        toggleAutoSaveLogs,
        uiScale,
        setUiScale,
        outputPaths,
    } = useAppStore(
        useShallow((state) => ({
            isSettingsOpen: state.isSettingsOpen,
            toggleSettings: state.toggleSettings,
            setOutputPath: state.setOutputPath,
            gpuPreference: state.gpuPreference,
            setGpuPreference: state.setGpuPreference,
            autoSaveArchive: state.autoSaveArchive,
            toggleAutoSaveArchive: state.toggleAutoSaveArchive,
            autoSaveLogs: state.autoSaveLogs,
            toggleAutoSaveLogs: state.toggleAutoSaveLogs,
            uiScale: state.uiScale,
            setUiScale: state.setUiScale,
            outputPaths: state.outputPaths,
        }))
    )

    const [dependencies, setDependencies] = useState<DependencyStatus[]>([])
    const [clamUpdate, setClamUpdate] = useState('')
    const updateDefinitions = async () => {
        setClamUpdate('Updating…')
        try {
            const status = await invoke<DependencyStatus>('update_clamav')
            setDependencies(list => list.map(dep => dep.name === 'ClamAV' ? status : dep))
            setClamUpdate('Definitions checked')
        } catch (e) { setClamUpdate(String(e)) }
    }
    const [encoderStatus, setEncoderStatus] = useState('')
    const [gpus, setGpus] = useState<GpuInfo[]>([])
    const [isRedownloading, setIsRedownloading] = useState<string | null>(null)
    const [downloadPercent, setDownloadPercent] = useState<number | null>(null)
    const [isTestingEngines, setIsTestingEngines] = useState(false)
    const [selfTestFilter, setSelfTestFilter] = useState<'all' | 'failed' | 'passed'>('all')
    const [selfTestExpanded, setSelfTestExpanded] = useState(true)
    const [testError, setTestError] = useState('')
    const [selfTestSummary, setSelfTestSummary] = useState<{
        passed: number
        failed: number
        total: number
        totalDurationMs: number
        results?: {
            name: string
            category: string
            sourceFile: string
            targetFormat: string
            passed: boolean
            outputBytes: number
            durationMs: number
            detail: string
        }[]
    } | null>(null)
    const [localScale, setLocalScale] = useState(uiScale)
    const settingsDataLoadedRef = useRef(false)
    const settingsDataLoadingRef = useRef(false)
    const closeButton = useRef<HTMLButtonElement>(null)
    const zoomTimeoutRef = useRef<number | null>(null)

    useEffect(() => {
        setLocalScale(uiScale)
    }, [uiScale])

    useEffect(() => {
        if (!window.electron?.on) return
        const unlisten = window.electron.on('fromMain', (data: any) => {
            if (data?.type === 'downloadProgress' && typeof data.percent === 'number') {
                setDownloadPercent(data.percent)
            }
        })
        return () => {
            if (typeof unlisten === 'function') unlisten()
        }
    }, [])

    useEffect(() => {
        if (!isSettingsOpen) return
        const previous = document.activeElement as HTMLElement | null
        closeButton.current?.focus({ preventScroll: true })

        const onKey = (event: KeyboardEvent) => {
            if (event.key === 'Escape' && !document.querySelector('[data-onboarding]')) {
                event.preventDefault()
                useAppStore.getState().setSettingsOpen(false)
            }
        }

        const onPointerDown = (event: PointerEvent) => {
            if (document.querySelector('[data-onboarding]')) return
            const target = event.target as HTMLElement | null
            if (!target) return
            if (target.closest('[data-settings-drawer]') || target.closest('#tour-settings-btn')) return
            useAppStore.getState().setSettingsOpen(false)
        }

        window.addEventListener('keydown', onKey)
        window.addEventListener('pointerdown', onPointerDown)
        return () => {
            window.removeEventListener('keydown', onKey)
            window.removeEventListener('pointerdown', onPointerDown)
            previous?.focus({ preventScroll: true })
        }
    }, [isSettingsOpen])

    useEffect(() => {
        if (
            !isSettingsOpen ||
            !window.electron?.invoke ||
            settingsDataLoadedRef.current ||
            settingsDataLoadingRef.current
        )
            return

        const loadSettingsData = async () => {
            settingsDataLoadingRef.current = true
            try {
                const [dependencyResult, gpuResult] = await Promise.all([
                    window.electron.invoke<DependencyStatus[]>('checkDependencies'),
                    window.electron.invoke<GpuInfo[]>('detectGpus'),
                ])

                const dependencyList = Array.isArray(dependencyResult) ? dependencyResult : []
                const gpuList = Array.isArray(gpuResult) ? gpuResult : []
                setDependencies(dependencyList)
                setGpus(gpuList)
                settingsDataLoadedRef.current = true
                if (gpuList.length && !gpuList.some(gpu => gpu.name === gpuPreference)) setGpuPreference(gpuList[0].name)
            } finally {
                settingsDataLoadingRef.current = false
            }
        }

        void loadSettingsData().catch((error) => console.error('Failed to load settings data:', error))
    }, [gpuPreference, isSettingsOpen, setGpuPreference])

    useEffect(() => {
        const selected = gpus.find(gpu => gpu.name === gpuPreference)
        if (!isSettingsOpen || !selected) return
        let cancelled = false
        setEncoderStatus('Checking hardware encoding…')
        const finish = (result: unknown) => { if (!cancelled) setEncoderStatus(String(result)) }
        void invoke<string>('check_encoder', { vendor: selected.vendor }).then(finish, finish)
        return () => { cancelled = true }
    }, [isSettingsOpen, gpus, gpuPreference])

    const handleRunSelfTest = async () => {
        if (!window.electron?.invoke || isTestingEngines) return
        setIsTestingEngines(true)
        setSelfTestSummary(null)
        setTestError('')
        try {
            const report = await window.electron.invoke<{
                passed: number
                failed: number
                total: number
                totalDurationMs: number
                results?: {
                    name: string
                    category: string
                    sourceFile: string
                    targetFormat: string
                    passed: boolean
                    outputBytes: number
                    durationMs: number
                    detail: string
                }[]
            }>('runSelfTest')
            if (!report || typeof report.passed !== 'number') throw new Error(String((report as {error?:string})?.error || 'No test report returned'))
            if (report && typeof report.passed === 'number') {
                setSelfTestSummary(report)
                setSelfTestExpanded(true)
                setSelfTestFilter('all')
                useAppStore
                    .getState()
                    .addLog(
                        `Engine Self-Test complete: ${report.passed}/${report.total} passed in ${report.totalDurationMs}ms`
                    )
            }
        } catch (error) {
            setTestError(String(error))
        } finally {
            setIsTestingEngines(false)
        }
    }

    const handleRedownload = async (depName: string) => {
        if (!window.electron?.invoke) return
        setIsRedownloading(depName)
        setDownloadPercent(0)
        if (depName === 'clamav') setClamUpdate('Installing ClamAV…')
        try {
            const res = await window.electron.invoke<{ success?: boolean; error?: string }>('downloadDependency', depName)
            if (depName === 'clamav') {
                setClamUpdate(res?.error ? String(res.error) : 'Installed & definitions updated')
            }
            const deps = await window.electron.invoke<DependencyStatus[]>('checkDependencies')
            setDependencies(deps)
        } catch (e) {
            if (depName === 'clamav') setClamUpdate(String(e))
        } finally {
            setIsRedownloading(null)
            setDownloadPercent(null)
        }
    }

    const handleSelectOutputFolder = async (type: 'video' | 'audio' | 'image' | 'doc') => {
        if (!window.electron) return
        const path = await window.electron.invoke('selectFolder')
        if (path) setOutputPath(type, path)
    }

    const commitScale = (val: number) => {
        setLocalScale(val)
        if (zoomTimeoutRef.current !== null) {
            window.clearTimeout(zoomTimeoutRef.current)
        }
        zoomTimeoutRef.current = window.setTimeout(() => {
            setUiScale(val)
            window.electron?.send('toMain', { type: 'setZoom', scale: val })
        }, 60)
    }

    return (
        <aside
            data-settings-drawer
            data-open={isSettingsOpen}
            aria-label="Settings"
            className="settings-drawer fixed top-10 bottom-0 right-0 w-96 max-w-full bg-[#0c0c0c] shadow-[-12px_0_32px_rgba(0,0,0,0.65)] z-50 flex flex-col font-mono text-xs overflow-hidden select-none"
        >
            {/* Header */}
            <div className="h-10 shrink-0 bg-[#121212] flex items-center px-4 justify-between">
                <div className="flex items-center gap-2 text-neutral-400">
                    <Settings className="w-3.5 h-3.5" />
                    <span className="font-bold tracking-wider">SETTINGS://CONFIG</span>
                </div>
                <button
                    ref={closeButton}
                    aria-label="Close settings"
                    onClick={toggleSettings}
                    className="p-1.5 hover:bg-white/5 rounded"
                >
                    <X className="w-4 h-4 text-neutral-500 hover:text-neutral-300" />
                </button>
            </div>

            {/* Content */}
            <div
                data-settings-scroll
                className="settings-scroll flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden custom-scrollbar"
            >
                {/* Archive & Logs Settings */}
                <Section
                    label="OUTPUT_HANDLING"
                    icon={Folder}
                    tooltip="Configure how your history and logs are saved."
                    id="tour-autosave-settings"
                >
                    <div className="space-y-2">
                        {/* Auto-Save Archive */}
                        <div
                            title="Automatically save conversion history to .txt file"
                            className="flex items-center justify-between bg-[#141414] rounded p-3"
                        >
                            <div className="flex items-center gap-2.5">
                                <Archive
                                    className={`w-3.5 h-3.5 ${
                                        autoSaveArchive ? 'text-neutral-300' : 'text-neutral-600'
                                    }`}
                                />
                                <span className="text-neutral-300">Auto-Save Archive</span>
                            </div>
                            <button
                                onClick={toggleAutoSaveArchive}
                                className={`w-9 h-5 rounded-full relative ${
                                    autoSaveArchive
                                        ? 'bg-[#333]'
                                        : 'bg-[#1f1f1f]'
                                }`}
                            >
                                <span
                                    className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full transition-transform duration-150 ${
                                        autoSaveArchive
                                            ? 'translate-x-4 bg-neutral-200'
                                            : 'translate-x-0 bg-neutral-500'
                                    }`}
                                />
                            </button>
                        </div>

                        {/* Auto-Save Logs */}
                        <div
                            title="Automatically save logs to .txt file when queue finishes"
                            className="flex items-center justify-between bg-[#141414] rounded p-3"
                        >
                            <div className="flex items-center gap-2.5">
                                <ScrollText
                                    className={`w-3.5 h-3.5 ${
                                        autoSaveLogs ? 'text-neutral-300' : 'text-neutral-600'
                                    }`}
                                />
                                <span className="text-neutral-300">Auto-Save Logs</span>
                            </div>
                            <button
                                onClick={toggleAutoSaveLogs}
                                className={`w-9 h-5 rounded-full relative ${
                                    autoSaveLogs
                                        ? 'bg-[#333]'
                                        : 'bg-[#1f1f1f]'
                                }`}
                            >
                                <span
                                    className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full transition-transform duration-150 ${
                                        autoSaveLogs
                                            ? 'translate-x-4 bg-neutral-200'
                                            : 'translate-x-0 bg-neutral-500'
                                    }`}
                                />
                            </button>
                        </div>
                    </div>
                </Section>

                {/* Output Path Section */}
                <Section
                    label="OUTPUT_PATHS"
                    icon={Folder}
                    tooltip="Set default directories for converted files by type."
                    id="tour-output-paths"
                >
                    <div className="space-y-4">
                        {(['video', 'audio', 'image', 'doc'] as const).map((type) => {
                            const TypeIcon = OUTPUT_TYPE_ICONS[type]
                            const value = outputPaths[type]
                            return (
                                <div key={type} className="space-y-1.5">
                                    <div className="text-[10px] text-neutral-400 uppercase flex items-center gap-1.5">
                                        <TypeIcon className="w-3 h-3 text-neutral-500" />
                                        <span>{type}</span>
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <div
                                            onClick={() => void handleSelectOutputFolder(type)}
                                            title={value || `Default: ../Converted Files/${type}`}
                                            className="flex-1 min-w-0 bg-[#141414] hover:bg-[#1a1a1a] rounded px-3 py-2 text-xs truncate cursor-pointer"
                                        >
                                            <span className={value ? 'text-neutral-300' : 'text-neutral-600'}>
                                                {value || `Default: ../Converted Files/${type}`}
                                            </span>
                                        </div>
                                        <button
                                            onClick={() => void handleSelectOutputFolder(type)}
                                            title={`Change save folder for ${type} files`}
                                            className="p-2 bg-[#141414] hover:bg-[#1e1e1e] rounded hover:text-neutral-200 text-neutral-400 shrink-0"
                                        >
                                            <Folder className="w-3.5 h-3.5" />
                                        </button>
                                    </div>
                                </div>
                            )
                        })}
                    </div>
                </Section>

                {/* UI Scale */}
                <Section
                    label="UI_SCALE"
                    icon={Monitor}
                    tooltip="Adjust the size of the application interface."
                    id="tour-ui-scale"
                >
                    <div className="flex items-center justify-between mb-3">
                        <span className="text-neutral-500 text-[10px]">Adjust Zoom</span>
                        <span className="text-neutral-300 bg-[#1a1a1a] px-2 py-0.5 rounded text-[10px]">
                            {localScale.toFixed(1)}x
                        </span>
                    </div>
                    <div>
                        <input
                            type="range"
                            min="0.5"
                            max="2.0"
                            step="0.1"
                            value={localScale}
                            onChange={(e) => commitScale(parseFloat(e.target.value))}
                            title="Drag to resize the application window content"
                            className="w-full accent-neutral-400 h-1 bg-[#222] rounded-lg appearance-none cursor-pointer"
                        />
                    </div>
                    <div className="flex justify-between text-[10px] text-neutral-600 mt-2">
                        <span>0.5x</span>
                        <span>1.0x</span>
                        <span>2.0x</span>
                    </div>
                </Section>

                {/* GPU Selection */}
                <Section
                    label="GPU_ACCELERATION"
                    icon={Monitor}
                    tooltip="Select which Graphics Processing Unit to use."
                    id="tour-gpu-settings"
                >
                    <div className="relative">
                        <select
                            value={gpuPreference || ''}
                            onChange={(e) => setGpuPreference(e.target.value)}
                            title="Select specific GPU for hardware encoding (NVENC/AMF/QSV/VAAPI)"
                            className="w-full bg-[#141414] hover:bg-[#1a1a1a] rounded px-3 py-2 text-neutral-300 focus:outline-none cursor-pointer appearance-none pr-8"
                        >
                            {gpus.map((gpu, i) => (
                                <option
                                    key={i}
                                    value={gpu.name}
                                    className="bg-[#111] text-neutral-300"
                                    style={{ backgroundColor: '#111', color: '#d4d4d4' }}
                                >
                                    {gpu.name}
                                </option>
                            ))}
                            {gpus.length === 0 && (
                                <option
                                    value=""
                                    className="bg-[#111] text-neutral-300"
                                    style={{ backgroundColor: '#111', color: '#d4d4d4' }}
                                >
                                    Detecting GPUs...
                                </option>
                            )}
                        </select>
                        <ChevronDown className="absolute right-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-neutral-500 pointer-events-none" />
                    </div>
                    <p className="text-neutral-600 mt-2 text-[10px]">
                        {encoderStatus || 'Select a GPU to check hardware encoding.'}
                    </p>
                </Section>

                {/* Installed Dependencies */}
                <Section
                    label="INSTALLED_DEPENDENCIES"
                    icon={HardDrive}
                    tooltip="Manage external tools."
                    id="tour-dependencies"
                >
                    <div className="space-y-2">
                        {dependencies.map((dep) => (
                            <div
                                key={dep.name}
                                className="bg-[#141414] rounded p-3 flex items-center gap-3"
                            >
                                <div
                                    className={`w-6 h-6 rounded flex items-center justify-center shrink-0 ${
                                        dep.found
                                            ? 'bg-[#1e1e1e]'
                                            : 'bg-red-500/15'
                                    }`}
                                >
                                    {dep.found ? (
                                        <Check className="w-3 h-3 text-neutral-300" />
                                    ) : (
                                        <AlertTriangle className="w-3 h-3 text-red-400" />
                                    )}
                                </div>
                                <div className="flex-1 min-w-0">
                                    <div className="text-neutral-300">{dep.name}{['ClamAV','python','pdf2docx'].includes(dep.name) && ' · Optional'}</div>
                                    {dep.name === 'ClamAV' && <div className="text-neutral-400 text-[11px]">
                                        {isRedownloading === 'clamav'
                                            ? downloadPercent !== null && downloadPercent >= 99
                                                ? 'Extracting & downloading virus definitions…'
                                                : `Downloading ClamAV${downloadPercent !== null ? ` (${downloadPercent}%)` : '…'}`
                                            : dep.found
                                              ? clamUpdate || 'Local threat scanner'
                                              : clamUpdate || 'Optional local threat scanner'}
                                    </div>}
                                    <div className="text-neutral-600 text-[10px] truncate">
                                        {isRedownloading === dep.name.toLowerCase()
                                            ? downloadPercent !== null && downloadPercent >= 99
                                                ? 'Extracting...'
                                                : `Downloading${downloadPercent !== null ? ` (${downloadPercent}%)` : '...'}`
                                            : dep.found
                                              ? dep.version || 'Installed'
                                              : 'Not found'}
                                    </div>
                                </div>
                                {dep.name === 'python' || (dep.name === 'pdf2docx' && !dependencies.some(d=>d.name==='python' && d.found)) ? (
                                    <span className="text-[10px] text-neutral-400">{dep.name==='python' ? 'System managed' : 'Uses PDF tools'}</span>
                                ) : dep.name === 'ClamAV' ? (
                                    dep.found ? (
                                        <button onClick={updateDefinitions} disabled={clamUpdate==='Updating…'}
                                            className="text-xs text-blue-300 disabled:opacity-50">Update definitions</button>
                                    ) : (
                                        <button
                                            onClick={() => handleRedownload('clamav')}
                                            disabled={isRedownloading === 'clamav'}
                                            className="text-xs text-blue-300 hover:text-blue-200 disabled:opacity-50"
                                        >
                                            {isRedownloading === 'clamav' ? 'Installing…' : 'Install'}
                                        </button>
                                    )
                                ) : <button
                                    onClick={() => handleRedownload(dep.name.toLowerCase())}
                                    disabled={isRedownloading === dep.name.toLowerCase()}
                                    title={`Reinstall ${dep.name}`}
                                    className={`p-1.5 rounded ${
                                        isRedownloading === dep.name.toLowerCase()
                                            ? 'bg-[#222] text-neutral-300'
                                            : 'hover:bg-white/5 text-neutral-500 hover:text-neutral-300'
                                    }`}
                                >
                                    <RefreshCw
                                        className={`w-3.5 h-3.5 ${
                                            isRedownloading === dep.name.toLowerCase() ? 'animate-spin' : ''
                                        }`}
                                    />
                                </button>}
                            </div>
                        ))}
                    </div>
                </Section>

                {/* Re-download All */}
                <div id="tour-dependency-manager" className="p-4 space-y-2.5 bg-[#0c0c0c]">
                    <PortalTooltip text="Global controls for all dependencies." placement="right" xOffset={-5}>
                        <div className="flex items-center gap-2 text-neutral-500 mb-1 w-max cursor-help">
                            <Download className="w-3.5 h-3.5" />
                            <span>DEPENDENCY_MANAGER</span>
                        </div>
                    </PortalTooltip>
                    <button
                        onClick={handleRunSelfTest}
                        disabled={isTestingEngines}
                        className="w-full bg-[#141414] hover:bg-[#1c1c1c] rounded px-4 py-2.5 text-neutral-300 flex items-center justify-center gap-2 text-xs disabled:opacity-50"
                    >
                        <RefreshCw className={`w-4 h-4 ${isTestingEngines ? 'animate-spin' : ''}`} />
                        {isTestingEngines ? 'TESTING ALL ENGINES...' : 'VERIFY ALL ENGINES (SELF-TEST)'}
                    </button>

                    {testError && <p role="alert" className="text-red-300 break-words">Self-test failed: {testError}</p>}
                    {selfTestSummary && (() => {
                        const allResults = Array.isArray(selfTestSummary.results) ? selfTestSummary.results : []
                        // Pin failed tests first in "all" view so issues jump out immediately
                        const sorted = allResults.slice().sort((a, b) => Number(a.passed) - Number(b.passed))
                        const filtered = sorted.filter(item =>
                            selfTestFilter === 'failed'
                                ? !item.passed
                                : selfTestFilter === 'passed'
                                    ? item.passed
                                    : true,
                        )
                        return (
                            <div className="bg-[#141414] rounded overflow-hidden">
                                <button
                                    type="button"
                                    onClick={() => setSelfTestExpanded(v => !v)}
                                    className="w-full px-3 py-2 flex items-center justify-between text-[11px] text-neutral-300 hover:bg-[#1a1a1a] transition-none"
                                >
                                    <span className="flex items-center gap-2">
                                        <span className={selfTestSummary.failed > 0 ? 'text-amber-400 font-medium' : 'text-emerald-400 font-medium'}>
                                            {selfTestSummary.passed}/{selfTestSummary.total} passed
                                        </span>
                                        {selfTestSummary.failed > 0 && (
                                            <span className="px-1.5 py-0.5 rounded bg-red-500/15 text-red-400 text-[10px]">
                                                {selfTestSummary.failed} failed
                                            </span>
                                        )}
                                    </span>
                                    <span className="flex items-center gap-1.5 text-neutral-500 tabular-nums">
                                        <span>{(selfTestSummary.totalDurationMs / 1000).toFixed(1)}s</span>
                                        <ChevronDown className={`w-3 h-3 transition-transform ${selfTestExpanded ? 'rotate-180' : ''}`} />
                                    </span>
                                </button>

                                {selfTestExpanded && allResults.length > 0 && (
                                    <div className="bg-[#0e0e0e] p-2 space-y-2">
                                        <div className="grid grid-cols-3 gap-1">
                                            {(
                                                [
                                                    { id: 'all', label: `All (${allResults.length})` },
                                                    { id: 'failed', label: `Failed (${selfTestSummary.failed})` },
                                                    { id: 'passed', label: `Passed (${selfTestSummary.passed})` },
                                                ] as const
                                            ).map(tab => (
                                                <button
                                                    key={tab.id}
                                                    type="button"
                                                    onClick={() => setSelfTestFilter(tab.id)}
                                                    className={`py-1 rounded text-[10px] transition-none ${
                                                        selfTestFilter === tab.id
                                                            ? 'bg-[#242424] text-white font-medium'
                                                            : 'bg-[#151515] text-neutral-500 hover:text-neutral-300'
                                                    }`}
                                                >
                                                    {tab.label}
                                                </button>
                                            ))}
                                        </div>

                                        <div className="max-h-56 overflow-y-auto custom-scrollbar space-y-1 pr-0.5">
                                            {filtered.length === 0 ? (
                                                <div className="text-[10px] text-neutral-500 text-center py-2">
                                                    No tests in this filter.
                                                </div>
                                            ) : (
                                                filtered.map((item, idx) => (
                                                    <div
                                                        key={`${item.name}-${idx}`}
                                                        className={`rounded px-2 py-1.5 text-[10px] ${
                                                            item.passed ? 'bg-[#141414]' : 'bg-red-500/10'
                                                        }`}
                                                    >
                                                        <div className="flex items-center justify-between gap-2">
                                                            <div className="flex items-center gap-1.5 min-w-0">
                                                                {item.passed ? (
                                                                    <Check className="w-3 h-3 text-emerald-400 shrink-0" />
                                                                ) : (
                                                                    <X className="w-3 h-3 text-red-400 shrink-0" />
                                                                )}
                                                                <span className={`truncate ${item.passed ? 'text-neutral-200' : 'text-red-200 font-medium'}`}>
                                                                    {item.name}
                                                                </span>
                                                            </div>
                                                            <span className="text-neutral-500 tabular-nums shrink-0">
                                                                {item.durationMs >= 1000
                                                                    ? `${(item.durationMs / 1000).toFixed(1)}s`
                                                                    : `${item.durationMs}ms`}
                                                            </span>
                                                        </div>
                                                        {!item.passed && item.detail && (
                                                            <div className="mt-1 pl-4 text-[10px] text-red-300/85 break-words leading-snug select-text">
                                                                {item.detail}
                                                            </div>
                                                        )}
                                                    </div>
                                                ))
                                            )}
                                        </div>
                                    </div>
                                )}
                            </div>
                        )
                    })()}

                    <button
                        onClick={() => {
                            dependencies.forEach((dep) => {
                                if (!dep.found && !['ClamAV','python','pdf2docx'].includes(dep.name)) handleRedownload(dep.name.toLowerCase())
                            })
                        }}
                        className="w-full bg-[#141414] hover:bg-[#1c1c1c] rounded px-4 py-2.5 text-neutral-300 flex items-center justify-center gap-2 text-xs"
                    >
                        <Download className="w-4 h-4" />
                        REINSTALL MISSING DEPENDENCIES
                    </button>

                    <button
                        onClick={async () => {
                            if (
                                confirm(
                                    'Are you sure you want to delete all dependencies? You will need to download them again.'
                                )
                            ) {
                                if (window.electron?.invoke) {
                                    await window.electron.invoke('deleteAllDependencies')
                                    const deps = await window.electron.invoke<DependencyStatus[]>(
                                        'checkDependencies'
                                    )
                                    setDependencies(deps)
                                }
                            }
                        }}
                        className="w-full bg-red-500/10 text-red-400 rounded px-4 py-2.5 hover:bg-red-500/20 flex items-center justify-center gap-2 text-xs"
                    >
                        <AlertTriangle className="w-4 h-4" />
                        DELETE ALL DEPENDENCIES
                    </button>

                    {(onReplayOnboarding || onReplaySplash) && (
                        <div className="pt-2 flex items-center gap-2">
                            {onReplayOnboarding && (
                                <button
                                    onClick={onReplayOnboarding}
                                    className="flex-1 bg-[#141414] hover:bg-[#1c1c1c] rounded px-3 py-2 text-neutral-400 hover:text-neutral-200 flex items-center justify-center gap-1.5 text-[11px]"
                                >
                                    <Play className="w-3 h-3" />
                                    <span>Replay Tour</span>
                                </button>
                            )}
                            {onReplaySplash && (
                                <button
                                    onClick={onReplaySplash}
                                    className="flex-1 bg-[#141414] hover:bg-[#1c1c1c] rounded px-3 py-2 text-neutral-400 hover:text-neutral-200 flex items-center justify-center gap-1.5 text-[11px]"
                                >
                                    <Play className="w-3 h-3" />
                                    <span>Replay Splash</span>
                                </button>
                            )}
                        </div>
                    )}
                </div>
            </div>

            {/* Footer */}
            <div className="p-3 bg-[#0a0a0a]">
                <p className="text-neutral-500 text-center">Shift v1.0.0</p>
            </div>
        </aside>
    )
}
