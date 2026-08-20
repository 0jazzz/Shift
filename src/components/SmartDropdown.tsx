import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'framer-motion'
import { Check, ChevronDown } from 'lucide-react'

interface SmartDropdownProps {
    options: string[]
    value: string
    onChange: (value: string) => void
    align?: 'left' | 'right'
    compact?: boolean
}

interface MenuPosition {
    top: number
    left: number
    width: number
    openUp: boolean
}

export default function SmartDropdown({ options, value, onChange, align = 'left', compact = false }: SmartDropdownProps) {
    const [isOpen, setIsOpen] = useState(false)
    const [position, setPosition] = useState<MenuPosition>({ top: 0, left: 0, width: 124, openUp: false })
    const buttonRef = useRef<HTMLButtonElement>(null)
    const menuRef = useRef<HTMLDivElement>(null)
    const menuId = useId()

    const updatePosition = useCallback(() => {
        const rect = buttonRef.current?.getBoundingClientRect()
        if (!rect) return

        const menuHeight = Math.min(options.length * 37 + 8, 264)
        const openUp = window.innerHeight - rect.bottom < menuHeight + 12 && rect.top > menuHeight
        const width = Math.max(rect.width, 124)
        const left = align === 'right' ? rect.right - width : rect.left

        setPosition({
            top: openUp ? rect.top - 6 : rect.bottom + 6,
            left: Math.max(8, Math.min(left, window.innerWidth - width - 8)),
            width,
            openUp,
        })
    }, [align, options.length])

    useEffect(() => {
        if (!isOpen) return
        updatePosition()

        const handlePointerDown = (event: PointerEvent) => {
            const target = event.target as Node
            if (!buttonRef.current?.contains(target) && !menuRef.current?.contains(target)) setIsOpen(false)
        }
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setIsOpen(false)
                buttonRef.current?.focus()
            }
        }

        document.addEventListener('pointerdown', handlePointerDown)
        document.addEventListener('keydown', handleKeyDown)
        window.addEventListener('resize', updatePosition)
        window.addEventListener('scroll', updatePosition, true)
        return () => {
            document.removeEventListener('pointerdown', handlePointerDown)
            document.removeEventListener('keydown', handleKeyDown)
            window.removeEventListener('resize', updatePosition)
            window.removeEventListener('scroll', updatePosition, true)
        }
    }, [isOpen, updatePosition])

    return (
        <>
            <button
                ref={buttonRef}
                type="button"
                onClick={() => {
                    updatePosition()
                    setIsOpen(open => !open)
                }}
                className={`format-select ${compact ? 'format-select--compact' : ''} ${isOpen ? 'format-select--open' : ''}`}
                aria-haspopup="listbox"
                aria-expanded={isOpen}
                aria-controls={menuId}
            >
                <span className={value === 'Select' ? 'text-white/35' : 'text-white/90'}>{value}</span>
                <ChevronDown className={`h-3.5 w-3.5 text-white/35 transition-transform duration-150 ${isOpen ? 'rotate-180' : ''}`} />
            </button>

            {createPortal(
                <AnimatePresence>
                    {isOpen && (
                        <motion.div
                            ref={menuRef}
                            id={menuId}
                            role="listbox"
                            aria-label="Output format"
                            initial={{ opacity: 0, y: position.openUp ? 5 : -5, scale: 0.985 }}
                            animate={{ opacity: 1, y: position.openUp ? '-100%' : 0, scale: 1 }}
                            exit={{ opacity: 0, y: position.openUp ? 'calc(-100% + 4px)' : -4, scale: 0.985 }}
                            transition={{ duration: 0.11, ease: [0.2, 0.8, 0.2, 1] }}
                            style={{
                                position: 'fixed',
                                top: position.top,
                                left: position.left,
                                width: position.width,
                                transformOrigin: position.openUp ? 'bottom' : 'top',
                            }}
                            className="z-[200] max-h-64 overflow-y-auto rounded-xl border border-white/[0.11] bg-[#14151d]/95 p-1 shadow-[0_18px_60px_rgba(0,0,0,0.55)] backdrop-blur-2xl custom-scrollbar"
                        >
                            {options.map(option => (
                                <button
                                    key={option}
                                    type="button"
                                    role="option"
                                    aria-selected={value === option}
                                    onClick={() => {
                                        onChange(option)
                                        setIsOpen(false)
                                        buttonRef.current?.focus()
                                    }}
                                    className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
                                        value === option
                                            ? 'bg-violet-500/15 text-violet-200'
                                            : 'text-white/55 hover:bg-white/[0.06] hover:text-white'
                                    }`}
                                >
                                    <span>{option}</span>
                                    {value === option && <Check className="h-3.5 w-3.5" />}
                                </button>
                            ))}
                        </motion.div>
                    )}
                </AnimatePresence>,
                document.body,
            )}
        </>
    )
}
