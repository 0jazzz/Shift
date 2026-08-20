import { useState, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { motion } from 'framer-motion'
import { X, Folder, Settings, HardDrive, Download, Check, AlertTriangle, RefreshCw, Monitor, ChevronDown } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '../store/appStore'

// ... existing interfaces ...

// ... SettingsDrawer component ...
// (I will target the specific areas)

// Helper Components

function Section({ label, icon: Icon, children, tooltip, id }: { label: string, icon: any, children: React.ReactNode, tooltip: string, id?: string }) {
    return (
        <section id={id} className="border-b border-white/[0.065] p-5">
            {/* Header with portal tooltip */}
            <PortalTooltip text={tooltip} placement="right">
                <div className="mb-4 flex w-max cursor-help items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-white/35">
                    <Icon className="h-3.5 w-3.5 text-violet-300/65" />
                    <span>{label}</span>
                </div>
            </PortalTooltip>
            {children}
        </section>
    )
}

function PortalTooltip({ text, children, placement = 'top', xOffset = 0 }: { text: string, children: React.ReactNode, placement?: 'top' | 'right', xOffset?: number }) {
    const [show, setShow] = useState(false)
    const [pos, setPos] = useState({ top: 0, left: 0 })
    const triggerRef = useRef<HTMLDivElement>(null)

    const handleMouseEnter = () => {
        if (triggerRef.current) {
            const rect = triggerRef.current.getBoundingClientRect()
            if (placement === 'right') {
                setPos({
                    top: rect.top + rect.height / 2,
                    left: rect.right + 12 + xOffset
                })
            } else { // This handles 'top' placement
                setPos({
                    top: rect.top - 8,
                    left: rect.left + rect.width / 2 + xOffset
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
            {show && createPortal(
                <div
                    style={{
                        top: pos.top,
                        left: pos.left,
                        position: 'fixed',
                        zIndex: 9999,
                        // Always use the intended placement transform since we just shifted the 'left' coordinate
                        transform: placement === 'right' ? 'translateY(-50%)' : 'translate(-50%, -100%)'
                    }}
                    className="pointer-events-none"
                >
                    <div className={`
                        bg-[#222] border border-[#333] text-neutral-300 text-[10px] rounded px-2 py-1.5 shadow-xl
                        ${placement === 'right' ? 'w-max max-w-[240px] leading-tight' : 'whitespace-nowrap'}
                    `}>
                        {text}
                        {/* Arrow */}
                        <div
                            className={`
                                absolute w-0 h-0 border-4 border-transparent
                                ${placement === 'right'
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

function Tooltip({ text, placement = 'top' }: { text: string, placement?: 'top' | 'right' }) {
    // ... existing implementation for other tooltips ...
    if (placement === 'right') {
        return (
            <div className="absolute left-full top-1/2 -translate-y-1/2 ml-3 px-2 py-1.5 bg-[#222] border border-[#333] text-neutral-300 text-[10px] rounded opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none z-50 w-max max-w-[240px] leading-tight">
                {text}
                <div className="absolute top-1/2 right-full -translate-y-1/2 -mr-px border-4 border-transparent border-r-[#222]" />
            </div>
        )
    }
    return (
        <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 px-2 py-1 bg-[#222] border border-[#333] text-neutral-300 text-[10px] rounded opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none whitespace-nowrap z-50">
            {text}
            <div className="absolute top-full left-1/2 -translate-x-1/2 -mt-px border-4 border-transparent border-t-[#222]" />
        </div>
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

export default function SettingsDrawer() {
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
        outputPaths
    } = useAppStore(useShallow(state => ({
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
    })))

    const [dependencies, setDependencies] = useState<DependencyStatus[]>([])
    const [gpus, setGpus] = useState<GpuInfo[]>([])
    const [isRedownloading, setIsRedownloading] = useState<string | null>(null)

    useEffect(() => {
        if (!isSettingsOpen || !window.electron?.invoke) return
        let cancelled = false

        const loadHardware = async () => {
            const [dependencyResult, gpuResult] = await Promise.all([
                window.electron.invoke<DependencyStatus[]>('checkDependencies'),
                window.electron.invoke<GpuInfo[]>('detectGpus'),
            ])
            if (cancelled) return

            const dependencyList = Array.isArray(dependencyResult) ? dependencyResult : []
            const gpuList = Array.isArray(gpuResult) ? gpuResult : []
            setDependencies(dependencyList)
            setGpus(gpuList)
            if (gpuList.length > 0 && !gpuPreference) setGpuPreference(gpuList[0].name)
        }

        void loadHardware().catch(error => console.error('Failed to load settings data:', error))
        return () => { cancelled = true }
    }, [gpuPreference, isSettingsOpen, setGpuPreference])

    const handleRedownload = async (depName: string) => {
        if (!window.electron?.invoke) return
        setIsRedownloading(depName)
        await window.electron.invoke('downloadDependency', depName)
        const deps = await window.electron.invoke<DependencyStatus[]>('checkDependencies')
        setDependencies(deps)
        setIsRedownloading(null)
    }

    return (
        <>
            {/* Backdrop */}
            <div
                onClick={toggleSettings}
                className={`fixed inset-0 z-40 bg-black/65 backdrop-blur-[2px] transition-opacity duration-150 ${
                    isSettingsOpen ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
                }`}
            />

            {/* Drawer */}
            <div
                className={`fixed right-0 top-0 z-50 flex h-full w-[420px] max-w-[92vw] flex-col overflow-hidden border-l border-white/[0.08] bg-[#101117]/[0.98] text-xs shadow-[0_0_80px_rgba(0,0,0,0.65)] transition-transform duration-150 ease-out will-change-transform ${
                    isSettingsOpen ? 'translate-x-0' : 'translate-x-full'
                }`}
            >
                        {/* Header */}
                        <div className="flex h-14 items-center justify-between border-b border-white/[0.07] bg-white/[0.018] px-4">
                            <div className="flex items-center gap-3 text-white/70">
                                <div className="grid h-8 w-8 place-items-center rounded-lg border border-violet-400/20 bg-violet-500/10">
                                    <Settings className="h-3.5 w-3.5 text-violet-300" />
                                </div>
                                <div>
                                    <span className="block text-[13px] font-semibold text-white/85">Settings</span>
                                    <span className="mt-0.5 block text-[9px] uppercase tracking-[0.14em] text-white/25">Workspace preferences</span>
                                </div>
                            </div>
                            <button onClick={toggleSettings} className="icon-button" aria-label="Close settings">
                                <X className="h-4 w-4" />
                            </button>
                        </div>

                        {/* Content */}
                        <div className="flex-1 overflow-y-auto custom-scrollbar">

                            {/* Archive & Logs Settings */}
                            <Section label="Output handling" icon={Folder} tooltip="Configure how your history and logs are saved." id="tour-autosave-settings">
                                <div className="space-y-2">
                                    {/* Auto-Save Archive */}
                                    <div className="group relative flex items-center justify-between rounded-xl border border-white/[0.07] bg-white/[0.025] p-3.5 transition-colors hover:border-white/[0.12] hover:bg-white/[0.04]">
                                        <div className="flex items-center gap-3">
                                            <div className={`h-2 w-2 rounded-full ${autoSaveArchive ? 'bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.45)]' : 'bg-white/15'}`} />
                                            <span className="text-white/65">Auto-save history</span>
                                        </div>
                                        <button
                                            onClick={toggleAutoSaveArchive}
                                            className={`relative h-5 w-9 rounded-full transition-colors duration-150 ${autoSaveArchive ? 'bg-violet-500' : 'bg-white/10'}`}
                                        >
                                            <motion.div
                                                initial={false}
                                                animate={{ x: autoSaveArchive ? 16 : 0 }}
                                                transition={{ duration: 0.14 }}
                                                className="absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow"
                                            />
                                        </button>
                                        <div className="absolute top-full left-0 mt-2 px-2 py-1 bg-black border border-[#222] text-neutral-400 text-[10px] rounded opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none z-50 whitespace-nowrap">
                                            Automatically save conversion history to .txt file
                                        </div>
                                    </div>

                                    {/* Auto-Save Logs */}
                                    <div className="group relative flex items-center justify-between rounded-xl border border-white/[0.07] bg-white/[0.025] p-3.5 transition-colors hover:border-white/[0.12] hover:bg-white/[0.04]">
                                        <div className="flex items-center gap-3">
                                            <div className={`h-2 w-2 rounded-full ${autoSaveLogs ? 'bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.45)]' : 'bg-white/15'}`} />
                                            <span className="text-white/65">Auto-save logs</span>
                                        </div>
                                        <button
                                            onClick={toggleAutoSaveLogs}
                                            className={`relative h-5 w-9 rounded-full transition-colors duration-150 ${autoSaveLogs ? 'bg-violet-500' : 'bg-white/10'}`}
                                        >
                                            <motion.div
                                                initial={false}
                                                animate={{ x: autoSaveLogs ? 16 : 0 }}
                                                transition={{ duration: 0.14 }}
                                                className="absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow"
                                            />
                                        </button>
                                        <div className="absolute top-full left-0 mt-2 px-2 py-1 bg-black border border-[#222] text-neutral-400 text-[10px] rounded opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none z-50 whitespace-nowrap">
                                            Automatically save logs to .txt file when queue finishes
                                        </div>
                                    </div>
                                </div>
                            </Section>

                            {/* Output Path Section */}
                            <Section label="Output folders" icon={Folder} tooltip="Set default directories for converted files by type." id="tour-output-paths">
                                <div className="space-y-4">
                                    {(['video', 'audio', 'image', 'doc'] as const).map((type) => (
                                        <div key={type} className="space-y-1 group relative">
                                            <div className="text-[10px] text-neutral-500 uppercase flex items-center gap-1">
                                                <div className={`w-1.5 h-1.5 rounded-full ${type === 'video' ? 'bg-blue-500' :
                                                    type === 'audio' ? 'bg-green-500' :
                                                        type === 'image' ? 'bg-purple-500' :
                                                            'bg-yellow-500'
                                                    }`} />
                                                {type}
                                            </div>
                                            <div className="flex items-center gap-2">
                                                <input
                                                    type="text"
                                                    value={outputPaths[type]}
                                                    readOnly
                                                    placeholder={`Default: ../Converted Files/${type}`}
                                                    className="min-w-0 flex-1 rounded-lg border border-white/[0.07] bg-white/[0.025] px-3 py-2 text-xs text-white/55 placeholder-white/20 transition-colors focus:border-violet-400/35 focus:outline-none"
                                                />
                                                <button
                                                    onClick={async () => {
                                                        if (window.electron) {
                                                            const path = await window.electron.invoke('selectFolder')
                                                            if (path) setOutputPath(type, path)
                                                        }
                                                    }}
                                                    className="grid h-8 w-8 place-items-center rounded-lg border border-white/[0.08] bg-white/[0.03] text-white/35 transition-colors hover:border-violet-400/30 hover:bg-violet-500/10 hover:text-violet-200"
                                                >
                                                    <Folder className="w-3.5 h-3.5" />
                                                </button>
                                                <Tooltip text={`Change save folder for ${type} files.`} />
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </Section>

                            {/* UI Scale */}
                            <Section label="Interface scale" icon={Monitor} tooltip="Adjust the size of the application interface." id="tour-ui-scale">
                                <div className="flex items-center justify-between mb-3">
                                    <span className="text-neutral-500 text-[10px]">Adjust Zoom</span>
                                    <span className="rounded bg-violet-500/10 px-2 py-0.5 text-[10px] text-violet-300">
                                        {uiScale.toFixed(1)}x
                                    </span>
                                </div>
                                <div className="relative group">
                                    <input
                                        type="range"
                                        min="0.5"
                                        max="2.0"
                                        step="0.1"
                                        value={uiScale}
                                        onChange={(e) => {
                                            const val = parseFloat(e.target.value)
                                            setUiScale(val)
                                            window.electron?.send('toMain', { type: 'setZoom', scale: val })
                                        }}
                                        className="h-1 w-full cursor-pointer appearance-none rounded-lg bg-white/10 accent-violet-500"
                                    />
                                    <Tooltip text="Drag to resize the application window content." />
                                </div>
                                <div className="flex justify-between text-[10px] text-neutral-600 mt-2">
                                    <span>0.5x</span>
                                    <span>1.0x</span>
                                    <span>2.0x</span>
                                </div>
                            </Section>

                            {/* GPU Selection */}
                            <Section label="GPU acceleration" icon={Monitor} tooltip="Select which Graphics Processing Unit to use." id="tour-gpu-settings">
                                <div className="relative group">
                                    <div className="relative">
                                        <select
                                            value={gpuPreference || ''}
                                            onChange={(e) => setGpuPreference(e.target.value)}
                                            className="w-full cursor-pointer appearance-none rounded-lg border border-white/[0.08] bg-white/[0.03] px-3 py-2.5 pr-8 text-white/65 transition-colors hover:bg-white/[0.05] focus:border-violet-400/35 focus:outline-none"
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
                                    <Tooltip text="Select specific GPU for hardware encoding (NVENC/AMF/QSV)." />
                                </div>
                                <p className="text-neutral-600 mt-2 text-[10px]">
                                    Requires restart to fully apply changes if switching vendors.
                                </p>
                            </Section>

                            {/* Installed Dependencies */}
                            <Section label="Conversion engines" icon={HardDrive} tooltip="Manage external tools." id="tour-dependencies">
                                <div className="space-y-2">
                                    {dependencies.map((dep) => (
                                        <div
                                            key={dep.name}
                                            className="group relative flex items-center gap-3 rounded-xl border border-white/[0.07] bg-white/[0.025] p-3"
                                        >
                                            <div className={`w-6 h-6 rounded border flex items-center justify-center ${dep.found ? 'border-green-500/50 bg-green-500/10' : 'border-red-500/50 bg-red-500/10'
                                                }`}>
                                                {dep.found ? (
                                                    <Check className="w-3 h-3 text-green-400" />
                                                ) : (
                                                    <AlertTriangle className="w-3 h-3 text-red-400" />
                                                )}
                                            </div>
                                            <div className="flex-1 min-w-0">
                                                <div className="text-neutral-300">{dep.name}</div>
                                                <div className="text-neutral-600 text-[10px] truncate">
                                                    {dep.found ? (dep.version || 'Installed') : 'Not found'}
                                                </div>
                                            </div>
                                            <button
                                                onClick={() => handleRedownload(dep.name.toLowerCase())}
                                                disabled={isRedownloading === dep.name.toLowerCase()}
                                                className={`p-1.5 rounded transition-colors ${isRedownloading === dep.name.toLowerCase()
                                                    ? 'bg-blue-500/20 text-blue-400'
                                                    : 'hover:bg-white/5 text-neutral-500 hover:text-white'
                                                    }`}
                                            >
                                                <RefreshCw className={`w-3.5 h-3.5 ${isRedownloading === dep.name.toLowerCase() ? 'animate-spin' : ''}`} />
                                            </button>
                                            {/* Tooltip removed as requested */}
                                        </div>
                                    ))}
                                </div>
                            </Section>

                            {/* Re-download All */}
                            <div id="tour-dependency-manager" className="p-4 space-y-3">
                                <PortalTooltip text="Global controls for all dependencies." placement="right" xOffset={-5}>
                                    <div className="flex items-center gap-2 text-neutral-500 mb-1 relative group w-max">
                                        <Download className="w-3.5 h-3.5" />
                                        <span>Engine management</span>
                                    </div>
                                </PortalTooltip>
                                <button
                                    onClick={() => {
                                        dependencies.forEach(dep => {
                                            if (!dep.found) handleRedownload(dep.name.toLowerCase())
                                        })
                                    }}
                                    className="group relative flex w-full items-center justify-center gap-2 rounded-xl border border-white/[0.08] bg-white/[0.03] px-4 py-2.5 text-xs text-white/45 transition-colors hover:border-violet-400/25 hover:bg-violet-500/10 hover:text-white/80"
                                >
                                    <Download className="w-4 h-4" />
                                    Reinstall missing engines
                                </button>

                                <button
                                    onClick={async () => {
                                        if (confirm('Are you sure you want to delete all dependencies? You will need to download them again.')) {
                                            if (window.electron?.invoke) {
                                                await window.electron.invoke('deleteAllDependencies')
                                                const deps = await window.electron.invoke<DependencyStatus[]>('checkDependencies')
                                                setDependencies(deps)
                                            }
                                        }
                                    }}
                                    className="group relative flex w-full items-center justify-center gap-2 rounded-xl border border-rose-400/15 bg-rose-500/[0.07] px-4 py-2.5 text-xs text-rose-300/70 transition-colors hover:border-rose-400/25 hover:bg-rose-500/15 hover:text-rose-200"
                                >
                                    <AlertTriangle className="w-4 h-4" />
                                    Remove all engines
                                </button>
                            </div>
                        </div>

                        {/* Footer */}
                        <div className="border-t border-white/[0.065] bg-black/10 p-3">
                            <p className="text-center text-[9px] uppercase tracking-[0.16em] text-white/20">Shift 0.1 · Local conversion workspace</p>
                        </div>
            </div>
        </>
    )
}
