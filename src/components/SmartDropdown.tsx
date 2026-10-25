import { useState, useRef, useEffect, useLayoutEffect, useId } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, Check } from 'lucide-react'

interface SmartDropdownProps {
    options: string[]; value: string; onChange: (value: string) => void
    align?: 'left' | 'right'; disabled?: boolean; label?: string
}

export default function SmartDropdown({ options, value, onChange, align = 'left', disabled = false, label = 'Output format' }: SmartDropdownProps) {
    const [open, setOpen] = useState(false)
    const [active, setActive] = useState(0)
    const [position, setPosition] = useState({ left: 0, top: 0, width: 128, height: 256 })
    const button = useRef<HTMLButtonElement>(null)
    const menu = useRef<HTMLDivElement>(null)
    const id = useId()
    useLayoutEffect(() => {
        if (!open || !button.current) return
        const rect = button.current.getBoundingClientRect()
        const zoom = Number.parseFloat(document.body.style.zoom) || 1
        const width = Math.max(128, rect.width / zoom)
        const below = (window.innerHeight - rect.bottom) / zoom - 12
        const above = rect.top / zoom - 12
        const height = Math.min(260, Math.max(below, above), options.length * 40 + 8)
        setPosition({ left: Math.max(8, Math.min((align === 'right' ? rect.right / zoom - width : rect.left / zoom), window.innerWidth / zoom - width - 8)), top: below >= height ? rect.bottom / zoom + 6 : Math.max(8, rect.top / zoom - height - 6), width, height })
        setActive(Math.max(0, options.indexOf(value)))
        menu.current?.focus({ preventScroll: true })
    }, [open, align, options, value])

    useEffect(() => {
        if (!open) return
        const outside = (event: PointerEvent) => { if (!button.current?.contains(event.target as Node) && !menu.current?.contains(event.target as Node)) setOpen(false) }
        const reposition = (event: Event) => { if (!(event.target instanceof Node) || !menu.current?.contains(event.target)) setOpen(false) }
        document.addEventListener('pointerdown', outside)
        window.addEventListener('resize', reposition)
        window.addEventListener('scroll', reposition, true)
        return () => { document.removeEventListener('pointerdown', outside); window.removeEventListener('resize', reposition); window.removeEventListener('scroll', reposition, true) }
    }, [open])
    useEffect(() => { menu.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' }) }, [active])
    useEffect(() => { if (disabled) setOpen(false) }, [disabled])
    const choose = (option: string) => { onChange(option); setOpen(false); button.current?.focus({ preventScroll: true }) }
    const placeholder = value === 'Select' || value === 'Loading…'
    const displayValue = value === 'Select' ? 'Select format' : value

    return <>
        <button ref={button} type="button" className="format-selector" data-placeholder={placeholder || undefined} disabled={disabled} aria-label={label} aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? id : undefined}
            onClick={() => setOpen(!open)} onKeyDown={event => { if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setOpen(true) } }}>
            <span>{displayValue}</span><ChevronDown size={14} aria-hidden="true" />
        </button>
        {open && createPortal(<div ref={menu} id={id} role="listbox" aria-label={label} tabIndex={-1} aria-activedescendant={`${id}-${active}`} className="format-menu custom-scrollbar"
            style={{ left: position.left, top: position.top, width: position.width, maxHeight: position.height }}
            onKeyDown={event => {
                if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setOpen(false); button.current?.focus() }
                if (event.key === 'Tab') { setOpen(false); button.current?.focus() }
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setActive(index => (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length) }
                if (event.key === 'Home') { event.preventDefault(); setActive(0) }
                if (event.key === 'End') { event.preventDefault(); setActive(options.length - 1) }
                if ((event.key === 'Enter' || event.key === ' ') && options[active]) { event.preventDefault(); choose(options[active]) }
            }}>
            {options.map((option, index) => <div key={option} id={`${id}-${index}`} role="option" aria-selected={option === value} data-index={index} data-active={active === index} className="format-option" onPointerMove={() => setActive(index)} onClick={() => choose(option)}><span>{option}</span>{option === value && <Check size={14} />}</div>)}
        </div>, document.body)}
    </>
}
