import { useState, useRef, useEffect, useLayoutEffect, useId, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, Check } from 'lucide-react'

interface SmartDropdownProps {
    options: string[]
    value: string
    onChange: (value: string) => void
    align?: 'left' | 'right'
    disabled?: boolean
    label?: string
    placeholderText?: string
}

type FormatCategory = 'VIDEO' | 'AUDIO' | 'IMAGE' | 'DOC'

const VIDEO_FORMATS = new Set(['MP4', 'MKV', 'AVI', 'MOV', 'WEBM', 'WMV', 'FLV', 'MPEG', 'MPG', 'M4V', '3GP'])
const AUDIO_FORMATS = new Set(['MP3', 'WAV', 'FLAC', 'AAC', 'OGG', 'M4A', 'OPUS', 'WMA', 'AIFF'])
const IMAGE_FORMATS = new Set(['JPG', 'JPEG', 'PNG', 'GIF', 'WEBP', 'BMP', 'TIFF', 'TIF', 'ICO', 'AVIF', 'SVG', 'HEIC', 'HEIF'])

function getFormatCategory(fmt: string): FormatCategory {
    const upper = fmt.toUpperCase()
    if (VIDEO_FORMATS.has(upper)) return 'VIDEO'
    if (AUDIO_FORMATS.has(upper)) return 'AUDIO'
    if (IMAGE_FORMATS.has(upper)) return 'IMAGE'
    return 'DOC'
}

const CATEGORY_META: Record<FormatCategory, {
    label: string
    dot: string
    triggerActive: string
    optionActive: string
    headerText: string
}> = {
    VIDEO: {
        label: 'VIDEO',
        dot: 'bg-neutral-500',
        triggerActive: 'bg-[#1a1a1a] hover:bg-[#222] border-[#363636] text-neutral-300',
        optionActive: 'bg-[#262626] border-[#444] text-neutral-200 font-semibold',
        headerText: 'text-neutral-400',
    },
    AUDIO: {
        label: 'AUDIO',
        dot: 'bg-neutral-500',
        triggerActive: 'bg-[#1a1a1a] hover:bg-[#222] border-[#363636] text-neutral-300',
        optionActive: 'bg-[#262626] border-[#444] text-neutral-200 font-semibold',
        headerText: 'text-neutral-400',
    },
    IMAGE: {
        label: 'IMAGE',
        dot: 'bg-neutral-500',
        triggerActive: 'bg-[#1a1a1a] hover:bg-[#222] border-[#363636] text-neutral-300',
        optionActive: 'bg-[#262626] border-[#444] text-neutral-200 font-semibold',
        headerText: 'text-neutral-400',
    },
    DOC: {
        label: 'DOCUMENT',
        dot: 'bg-neutral-500',
        triggerActive: 'bg-[#1a1a1a] hover:bg-[#222] border-[#363636] text-neutral-300',
        optionActive: 'bg-[#262626] border-[#444] text-neutral-200 font-semibold',
        headerText: 'text-neutral-400',
    },
}

export default function SmartDropdown({
    options,
    value,
    onChange,
    align = 'right',
    disabled = false,
    label = 'Output format',
    placeholderText = 'SELECT FMT',
}: SmartDropdownProps) {
    const [open, setOpen] = useState(false)
    const [active, setActive] = useState(0)
    const [position, setPosition] = useState({ left: 0, top: 0, width: 228, maxHeight: 300 })
    const button = useRef<HTMLButtonElement>(null)
    const menu = useRef<HTMLDivElement>(null)
    const id = useId()

    const grouped = useMemo(() => {
        const groups: { category: FormatCategory; items: { option: string; index: number }[] }[] = []
        const byCat = new Map<FormatCategory, { option: string; index: number }[]>()
        options.forEach((option, index) => {
            const cat = getFormatCategory(option)
            let list = byCat.get(cat)
            if (!list) {
                list = []
                byCat.set(cat, list)
                groups.push({ category: cat, items: list })
            }
            list.push({ option, index })
        })
        return groups
    }, [options])

    useLayoutEffect(() => {
        if (!open || !button.current) return
        const rect = button.current.getBoundingClientRect()
        const zoom = Number.parseFloat(document.body.style.zoom) || 1
        const cols = options.length <= 2 ? Math.max(1, options.length) : 3
        const width = cols === 1 ? 140 : cols === 2 ? 176 : 232
        const below = (window.innerHeight - rect.bottom) / zoom - 12
        const above = rect.top / zoom - 12
        const rows = grouped.reduce((sum, g) => sum + Math.ceil(g.items.length / cols), 0)
        const headersHeight = grouped.length > 1 ? grouped.length * 20 : 22
        const estimatedHeight = Math.min(300, rows * 32 + headersHeight + 16)
        const maxHeight = Math.min(300, Math.max(below, above, 140))
        const placeBelow = below >= Math.min(estimatedHeight, maxHeight) || below >= above

        const rawLeft = align === 'right' ? rect.right / zoom - width : rect.left / zoom
        const clampedLeft = Math.max(8, Math.min(rawLeft, window.innerWidth / zoom - width - 8))
        const top = placeBelow
            ? rect.bottom / zoom + 5
            : Math.max(8, rect.top / zoom - Math.min(estimatedHeight, maxHeight) - 5)

        setPosition({ left: clampedLeft, top, width, maxHeight })
        setActive(Math.max(0, options.indexOf(value)))
        menu.current?.focus({ preventScroll: true })
    }, [open, align, options, value, grouped])

    useEffect(() => {
        if (!open) return
        const outside = (event: PointerEvent) => {
            if (!button.current?.contains(event.target as Node) && !menu.current?.contains(event.target as Node)) {
                setOpen(false)
            }
        }
        const reposition = (event: Event) => {
            if (!(event.target instanceof Node) || !menu.current?.contains(event.target)) {
                setOpen(false)
            }
        }
        document.addEventListener('pointerdown', outside)
        window.addEventListener('resize', reposition)
        window.addEventListener('scroll', reposition, true)
        return () => {
            document.removeEventListener('pointerdown', outside)
            window.removeEventListener('resize', reposition)
            window.removeEventListener('scroll', reposition, true)
        }
    }, [open])

    useEffect(() => {
        if (open) {
            menu.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' })
        }
    }, [active, open])

    useEffect(() => {
        if (disabled) setOpen(false)
    }, [disabled])

    const choose = (option: string) => {
        onChange(option)
        setOpen(false)
        button.current?.focus({ preventScroll: true })
    }

    const placeholder = value === 'Select' || value === 'Loading…'
    const displayValue = value === 'Select' ? placeholderText : value === 'Loading…' ? 'LOADING...' : value
    const selectedCategory = !placeholder ? getFormatCategory(value) : null
    const selectedMeta = selectedCategory ? CATEGORY_META[selectedCategory] : null
    const cols = options.length <= 2 ? Math.max(1, options.length) : 3

    return (
        <>
            <button
                ref={button}
                type="button"
                data-placeholder={placeholder || undefined}
                disabled={disabled}
                aria-label={label}
                aria-haspopup="listbox"
                aria-expanded={open}
                aria-controls={open ? id : undefined}
                onClick={() => setOpen(!open)}
                onKeyDown={event => {
                    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                        event.preventDefault()
                        setOpen(true)
                    }
                }}
                className={`h-7 min-w-[108px] px-2.5 rounded border font-mono text-[11px] flex items-center justify-between gap-2 shrink-0 transition-colors focus:outline-none focus-visible:outline-none ${
                    disabled
                        ? 'bg-[#111] border-[#1f1f1f] text-neutral-600 cursor-not-allowed'
                        : selectedMeta
                            ? selectedMeta.triggerActive
                            : open
                                ? 'bg-blue-500/15 border-blue-400 text-blue-300'
                                : 'bg-blue-500/10 hover:bg-blue-500/20 border-blue-500/40 hover:border-blue-400/60 text-blue-400 shadow-[0_0_12px_rgba(59,130,246,0.12)]'
                }`}
            >
                <span className={`truncate ${selectedMeta ? 'font-semibold tracking-wider text-neutral-300' : 'font-semibold tracking-wide text-blue-400'}`}>
                    {displayValue}
                </span>
                <ChevronDown
                    size={12}
                    aria-hidden="true"
                    className={`shrink-0 transition-transform duration-150 ${open ? 'rotate-180 text-blue-300' : selectedMeta ? 'text-neutral-500' : 'text-blue-400/80'}`}
                />
            </button>

            {open && createPortal(
                <div
                    ref={menu}
                    id={id}
                    role="listbox"
                    aria-label={label}
                    tabIndex={-1}
                    aria-activedescendant={`${id}-${active}`}
                    style={{
                        left: position.left,
                        top: position.top,
                        width: position.width,
                        maxHeight: position.maxHeight,
                    }}
                    className="fixed z-[6000] overflow-y-auto p-2 border border-[#2a2a2a] rounded-lg bg-[#0d0d0d] shadow-[0_16px_40px_rgba(0,0,0,0.9)] outline-none font-mono custom-scrollbar"
                    onKeyDown={event => {
                        if (event.key === 'Escape') {
                            event.preventDefault()
                            event.stopPropagation()
                            setOpen(false)
                            button.current?.focus()
                        }
                        if (event.key === 'Tab') {
                            setOpen(false)
                            button.current?.focus()
                        }
                        if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
                            event.preventDefault()
                            const step = event.key === 'ArrowDown' ? Math.min(cols, options.length) : 1
                            setActive(index => (index + step) % options.length)
                        }
                        if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
                            event.preventDefault()
                            const step = event.key === 'ArrowUp' ? Math.min(cols, options.length) : 1
                            setActive(index => (index - step + options.length) % options.length)
                        }
                        if (event.key === 'Home') {
                            event.preventDefault()
                            setActive(0)
                        }
                        if (event.key === 'End') {
                            event.preventDefault()
                            setActive(options.length - 1)
                        }
                        if ((event.key === 'Enter' || event.key === ' ') && options[active]) {
                            event.preventDefault()
                            choose(options[active])
                        }
                    }}
                >
                    {grouped.length <= 1 && (
                        <div className="px-1 pb-1.5 mb-1.5 border-b border-[#1f1f1f] flex items-center justify-between text-[9px] text-neutral-500 tracking-wider uppercase">
                            <span>TARGET FORMAT</span>
                            <span>{options.length} {options.length === 1 ? 'OPT' : 'OPTS'}</span>
                        </div>
                    )}

                    <div className="space-y-2">
                        {grouped.map(group => {
                            const meta = CATEGORY_META[group.category]
                            return (
                                <div key={group.category}>
                                    {grouped.length > 1 && (
                                        <div className="flex items-center gap-1.5 px-1 pb-1 text-[9px] font-semibold tracking-wider uppercase">
                                            <span className={`w-1.5 h-1.5 rounded-full ${meta.dot}`} />
                                            <span className={meta.headerText}>{meta.label}</span>
                                        </div>
                                    )}
                                    <div
                                        className="grid gap-1"
                                        style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
                                    >
                                        {group.items.map(({ option, index }) => {
                                            const isSelected = option === value
                                            const isHighlighted = active === index
                                            return (
                                                <div
                                                    key={option}
                                                    id={`${id}-${index}`}
                                                    role="option"
                                                    aria-selected={isSelected}
                                                    data-index={index}
                                                    data-active={isHighlighted}
                                                    onPointerMove={() => setActive(index)}
                                                    onClick={() => choose(option)}
                                                    className={`h-7 px-2 rounded border text-[11px] flex items-center justify-between cursor-pointer select-none transition-colors ${
                                                        isSelected
                                                            ? meta.optionActive
                                                            : isHighlighted
                                                                ? 'bg-[#1f1f1f] border-[#383838] text-white'
                                                                : 'bg-[#141414] border-[#1f1f1f] text-neutral-300 hover:bg-[#1c1c1c] hover:text-white'
                                                    }`}
                                                >
                                                    <span className="truncate">{option}</span>
                                                    {isSelected && <Check size={11} className="shrink-0 ml-1" />}
                                                </div>
                                            )
                                        })}
                                    </div>
                                </div>
                            )
                        })}
                    </div>
                </div>,
                document.body,
            )}
        </>
    )
}
