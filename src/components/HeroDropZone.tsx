import { useState, useCallback, useRef } from 'react'
import { motion } from 'framer-motion'
import { Upload, Folder, FileVideo, FileImage, Plus } from 'lucide-react'

interface HeroDropZoneProps {
    onFileDrop?: (files: FileList) => void
    compact?: boolean
}

export default function HeroDropZone({ onFileDrop, compact = false }: HeroDropZoneProps) {
    const [isDragging, setIsDragging] = useState(false)
    const inputRef = useRef<HTMLInputElement>(null)
    const pickerOpenRef = useRef(false)

    const handleDragOver = useCallback((e: React.DragEvent) => {
        e.preventDefault()
        setIsDragging(true)
    }, [])

    const handleDragLeave = useCallback((e: React.DragEvent) => {
        e.preventDefault()
        setIsDragging(false)
    }, [])

    const handleDrop = useCallback((e: React.DragEvent) => {
        e.preventDefault()
        setIsDragging(false)
        // Handled by native window listener in App.tsx to avoid duplicate entries in desktop.
        // Keep fallback only for browser-only environments to pass compilation checks.
        if (!('__TAURI_INTERNALS__' in window) && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
            onFileDrop?.(e.dataTransfer.files)
        }
    }, [onFileDrop])

    const handleClick = useCallback(async () => {
        if (pickerOpenRef.current) return
        pickerOpenRef.current = true

        try {
            if (window.electron?.invoke) {
                const paths = await window.electron.invoke<string[]>('selectFiles')
                if (Array.isArray(paths) && paths.length > 0) {
                    const selected = paths.map(path => ({
                        name: path.split('/').pop()?.split('\\').pop() || path,
                        path,
                        size: 0,
                    }))
                    void onFileDrop?.(selected as unknown as FileList)
                } else if (!('__TAURI_INTERNALS__' in window)) {
                    inputRef.current?.click()
                }
            } else {
                inputRef.current?.click()
            }
        } catch (error) {
            console.error('Failed to open file picker:', error)
        } finally {
            // Some Linux window managers replay the closing pointer event to the
            // webview. Keep the picker locked briefly so that cannot reopen it.
            window.setTimeout(() => { pickerOpenRef.current = false }, 400)
        }
    }, [onFileDrop])

    if (compact) {
        return (
            <div
                id="tour-dropzone"
                onClick={handleClick}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
                className={`dropzone shrink-0 relative rounded-md border font-mono overflow-hidden cursor-pointer transition-colors duration-100 ${
                    isDragging
                        ? 'border-blue-500 bg-blue-500/10'
                        : 'border-[#1f1f1f] hover:border-[#303030] bg-[#0a0a0a] hover:bg-[#0e0e0e]'
                }`}
            >
                <input
                    ref={inputRef}
                    type="file"
                    multiple
                    className="hidden"
                    onClick={event => event.stopPropagation()}
                    onChange={(event) => {
                        if (event.target.files?.length) void onFileDrop?.(event.target.files)
                        event.target.value = ''
                    }}
                />
                <div className="h-11 px-3.5 flex items-center justify-between gap-4">
                    <div className="flex items-center gap-3 min-w-0">
                        <div className={`w-7 h-7 rounded border flex items-center justify-center shrink-0 transition-colors ${
                            isDragging
                                ? 'border-blue-500/50 bg-blue-500/15 text-blue-400'
                                : 'border-[#242424] bg-[#121212] text-neutral-400'
                        }`}>
                            <Upload className="w-3.5 h-3.5" />
                        </div>
                        <span className="text-xs font-bold tracking-wider text-neutral-300 shrink-0">INPUT_HANDLER</span>
                        <div className="h-3.5 w-px bg-[#222] shrink-0 hidden sm:block" />
                        <span className="text-xs text-neutral-400 truncate hidden sm:inline">
                            {isDragging ? '>> RELEASE TO ADD FILES <<' : 'Drop more files or click to browse'}
                        </span>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#141414] border border-[#262626] text-[11px] text-neutral-300 font-medium">
                            <Plus className="w-3 h-3 text-blue-400" />
                            <span>ADD FILES</span>
                        </span>
                        <span className="bg-[#141414] border border-[#1f1f1f] px-1.5 py-0.5 rounded text-[10px] text-neutral-500 hidden md:inline">
                            DROP
                        </span>
                    </div>
                </div>
            </div>
        )
    }

    return (
        <motion.div
            id="tour-dropzone"
            onClick={handleClick}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            className={`dropzone relative rounded border font-mono overflow-hidden cursor-pointer transition-colors duration-100
        ${isDragging
                    ? 'border-blue-500 bg-blue-500/5'
                    : 'border-[#1a1a1a] hover:border-[#2a2a2a] bg-[#0a0a0a]'}`}
        >
            <input
                ref={inputRef}
                type="file"
                multiple
                className="hidden"
                onClick={event => event.stopPropagation()}
                onChange={(event) => {
                    if (event.target.files?.length) void onFileDrop?.(event.target.files)
                    event.target.value = ''
                }}
            />
            {/* Header Bar */}
            <div className="h-8 bg-[#111] border-b border-[#1a1a1a] flex items-center px-3 gap-2">
                <Upload className={`w-3.5 h-3.5 ${isDragging ? 'text-blue-400' : 'text-neutral-600'}`} />
                <span className="text-xs text-neutral-500">INPUT_HANDLER</span>
                <div className="ml-auto flex items-center gap-2 text-[10px] text-neutral-600">
                    <span className="bg-[#1a1a1a] px-1.5 py-0.5 rounded">DROP</span>
                    <span className="bg-[#1a1a1a] px-1.5 py-0.5 rounded">CLICK</span>
                </div>
            </div>

            {/* Main Content */}
            <div className="dropzone-content p-8 flex flex-col items-center justify-center">
                <div className="dropzone-icons flex items-center gap-6 mb-4">
                    <motion.div
                        animate={{ scale: isDragging ? 1.1 : 1, y: isDragging ? -5 : 0 }}
                        className="w-12 h-12 rounded-lg border border-[#222] bg-[#111] flex items-center justify-center"
                    >
                        <FileVideo className="w-6 h-6 text-blue-400/60" />
                    </motion.div>
                    <motion.div
                        animate={{ scale: isDragging ? 1.15 : 1, y: isDragging ? -8 : 0 }}
                        transition={{ delay: 0.05 }}
                        className="w-14 h-14 rounded-lg border border-[#222] bg-[#111] flex items-center justify-center"
                    >
                        <Folder className={`w-7 h-7 ${isDragging ? 'text-blue-400' : 'text-neutral-500'}`} />
                    </motion.div>
                    <motion.div
                        animate={{ scale: isDragging ? 1.1 : 1, y: isDragging ? -5 : 0 }}
                        transition={{ delay: 0.1 }}
                        className="w-12 h-12 rounded-lg border border-[#222] bg-[#111] flex items-center justify-center"
                    >
                        <FileImage className="w-6 h-6 text-purple-400/60" />
                    </motion.div>
                </div>

                <div className="text-center">
                    <div className="text-sm text-neutral-300 mb-1">
                        {isDragging ? '>> RELEASE TO IMPORT <<' : 'DROP FILES OR CLICK TO BROWSE'}
                    </div>
                    <div className="dropzone-formats text-xs text-neutral-500">
                        SUPPORTED: VIDEO | AUDIO | IMAGE | DOCUMENT | 50+ FORMATS
                    </div>
                </div>
            </div>

            {/* Animated Border */}
            {isDragging && (
                <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    className="absolute inset-0 border-2 border-blue-500 rounded pointer-events-none"
                />
            )}
        </motion.div>
    )
}
