import { useState, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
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
        <div id={id} className="p-4 border-b border-[#1a1a1a] bg-[#0a0a0a]">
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
    const [gpus, setGpus] = useState<GpuInfo[]>([])
    const [isRedownloading, setIsRedownloading] = useState<string | null>(null)
    const [downloadPercent, setDownloadPercent] = useState<number | null>(null)
    const [isTestingEngines, setIsTestingEngines] = useState(false)
    const [selfTestSummary, setSelfTestSummary] = useState<{
        passed: number
        failed: number
        total: number
        totalDurationMs: number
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
                if (gpuList.length > 0 && !gpuPreference) setGpuPreference(gpuList[0].name)
            } finally {
                settingsDataLoadingRef.current = false
            }
        }

        void loadSettingsData().catch((error) => console.error('Failed to load settings data:', error))
    }, [gpuPreference, isSettingsOpen, setGpuPreference])

    const handleRunSelfTest = async () => {
        if (!window.electron?.invoke || isTestingEngines) return
        setIsTestingEngines(true)
        setSelfTestSummary(null)
        try {
            const report = await window.electron.invoke<{
                passed: number
                failed: number
                total: number
                totalDurationMs: number
            }>('runSelfTest')
            if (report && typeof report.passed === 'number') {
                setSelfTestSummary(report)
                useAppStore
                    .getState()
                    .addLog(
                        `Engine Self-Test complete: ${report.passed}/${report.total} passed in ${report.totalDurationMs}ms`
                    )
            }
        } catch (error) {
            console.error('Self-test failed:', error)
        } finally {
            setIsTestingEngines(false)
        }
    }

    const handleRedownload = async (depName: string) => {
        if (!window.electron?.invoke) return
        setIsRedownloading(depName)
        setDownloadPercent(0)
        try {
            await window.electron.invoke('downloadDependency', depName)
            const deps = await window.electron.invoke<DependencyStatus[]>('checkDependencies')
            setDependencies(deps)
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
            className="settings-drawer fixed inset-y-0 right-0 w-96 max-w-full bg-[#0a0a0a] border-l border-[#1f1f1f] z-50 flex flex-col font-mono text-xs overflow-hidden select-none"
        >
            {/* Header */}
            <div className="h-10 shrink-0 bg-[#111] border-b border-[#1a1a1a] flex items-center px-4 justify-between">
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
                            className="flex items-center justify-between bg-[#111] border border-[#222] rounded p-3"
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
                                className={`w-9 h-5 rounded-full relative border ${
                                    autoSaveArchive
                                        ? 'bg-[#2a2a2a] border-[#444]'
                                        : 'bg-[#161616] border-[#262626]'
                                }`}
                            >
                                <span
                                    className={`absolute top-0.5 left-0.5 w-3.5 h-3.5 rounded-full transition-transform duration-150 ${
                                        autoSaveArchive
                                            ? 'translate-x-4 bg-neutral-300'
                                            : 'translate-x-0 bg-neutral-500'
                                    }`}
                                />
                            </button>
                        </div>

                        {/* Auto-Save Logs */}
                        <div
                            title="Automatically save logs to .txt file when queue finishes"
                            className="flex items-center justify-between bg-[#111] border border-[#222] rounded p-3"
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
                                className={`w-9 h-5 rounded-full relative border ${
                                    autoSaveLogs
                                        ? 'bg-[#2a2a2a] border-[#444]'
                                        : 'bg-[#161616] border-[#262626]'
                                }`}
                            >
                                <span
                                    className={`absolute top-0.5 left-0.5 w-3.5 h-3.5 rounded-full transition-transform duration-150 ${
                                        autoSaveLogs
                                            ? 'translate-x-4 bg-neutral-300'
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
                                            className="flex-1 min-w-0 bg-[#111] border border-[#222] rounded px-3 py-2 text-xs truncate cursor-pointer hover:border-[#363636]"
                                        >
                                            <span className={value ? 'text-neutral-300' : 'text-neutral-600'}>
                                                {value || `Default: ../Converted Files/${type}`}
                                            </span>
                                        </div>
                                        <button
                                            onClick={() => void handleSelectOutputFolder(type)}
                                            title={`Change save folder for ${type} files`}
                                            className="p-2 bg-[#111] border border-[#222] rounded hover:border-[#363636] hover:text-neutral-300 text-neutral-400 shrink-0"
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
                        <span className="text-neutral-300 bg-[#1a1a1a] border border-[#2a2a2a] px-2 py-0.5 rounded text-[10px]">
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
                            className="w-full bg-[#111] border border-[#222] rounded px-3 py-2 text-neutral-300 focus:outline-none focus:border-[#3a3a3a] cursor-pointer appearance-none pr-8"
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
                        Hardware encoding is applied automatically for supported video conversions.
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
                                className="bg-[#111] border border-[#1a1a1a] rounded p-3 flex items-center gap-3"
                            >
                                <div
                                    className={`w-6 h-6 rounded border flex items-center justify-center shrink-0 ${
                                        dep.found
                                            ? 'border-[#2e2e2e] bg-[#181818]'
                                            : 'border-red-500/40 bg-red-500/10'
                                    }`}
                                >
                                    {dep.found ? (
                                        <Check className="w-3 h-3 text-neutral-300" />
                                    ) : (
                                        <AlertTriangle className="w-3 h-3 text-red-400" />
                                    )}
                                </div>
                                <div className="flex-1 min-w-0">
                                    <div className="text-neutral-300">{dep.name}</div>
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
                                <button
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
                                </button>
                            </div>
                        ))}
                    </div>
                </Section>

                {/* Re-download All */}
                <div id="tour-dependency-manager" className="p-4 space-y-3 bg-[#0a0a0a]">
                    <PortalTooltip text="Global controls for all dependencies." placement="right" xOffset={-5}>
                        <div className="flex items-center gap-2 text-neutral-500 mb-1 w-max cursor-help">
                            <Download className="w-3.5 h-3.5" />
                            <span>DEPENDENCY_MANAGER</span>
                        </div>
                    </PortalTooltip>
                    <button
                        onClick={handleRunSelfTest}
                        disabled={isTestingEngines}
                        className="w-full bg-[#111] border border-[#222] rounded px-4 py-2.5 text-neutral-400 hover:text-neutral-300 hover:border-[#3a3a3a] flex items-center justify-center gap-2 text-xs disabled:opacity-50"
                    >
                        <RefreshCw className={`w-4 h-4 ${isTestingEngines ? 'animate-spin' : ''}`} />
                        {isTestingEngines ? 'TESTING ALL ENGINES...' : 'VERIFY ALL ENGINES (SELF-TEST)'}
                    </button>

                    {selfTestSummary && (
                        <div className="bg-[#111] border border-[#242424] rounded px-3 py-2 flex items-center justify-between text-[11px] text-neutral-300">
                            <span>
                                {selfTestSummary.passed}/{selfTestSummary.total} conversions passed
                            </span>
                            <span className="text-neutral-500">
                                {(selfTestSummary.totalDurationMs / 1000).toFixed(1)}s
                            </span>
                        </div>
                    )}

                    <button
                        onClick={() => {
                            dependencies.forEach((dep) => {
                                if (!dep.found) handleRedownload(dep.name.toLowerCase())
                            })
                        }}
                        className="w-full bg-[#111] border border-[#222] rounded px-4 py-2.5 text-neutral-400 hover:text-neutral-300 hover:border-[#3a3a3a] flex items-center justify-center gap-2 text-xs"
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
                        className="w-full bg-red-500/10 border border-red-500/20 text-red-500 rounded px-4 py-2.5 hover:bg-red-500/20 hover:border-red-500/40 flex items-center justify-center gap-2 text-xs"
                    >
                        <AlertTriangle className="w-4 h-4" />
                        DELETE ALL DEPENDENCIES
                    </button>

                    {(onReplayOnboarding || onReplaySplash) && (
                        <div className="pt-2 border-t border-[#1a1a1a] flex items-center gap-2">
                            {onReplayOnboarding && (
                                <button
                                    onClick={onReplayOnboarding}
                                    className="flex-1 bg-[#111] border border-[#222] rounded px-3 py-2 text-neutral-500 hover:text-neutral-300 hover:border-[#333] flex items-center justify-center gap-1.5 text-[11px]"
                                >
                                    <Play className="w-3 h-3" />
                                    <span>Replay Tour</span>
                                </button>
                            )}
                            {onReplaySplash && (
                                <button
                                    onClick={onReplaySplash}
                                    className="flex-1 bg-[#111] border border-[#222] rounded px-3 py-2 text-neutral-500 hover:text-neutral-300 hover:border-[#333] flex items-center justify-center gap-1.5 text-[11px]"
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
            <div className="p-3 border-t border-[#1a1a1a] bg-[#080808]">
                <p className="text-neutral-500 text-center">Shift v1.0.0</p>
            </div>
        </aside>
    )
}
