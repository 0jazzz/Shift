import { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react'
import { Monitor, ArrowRight, ArrowLeft, X, Sparkles, FolderArchive, ScrollText, HardDrive, Download, Folder, SlidersHorizontal } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { useAppStore } from '../store/appStore'

interface OnboardingProps { onComplete: () => void }

// Keep step definitions stable so store updates cannot restart the tour.
const tourSteps = [
    { title: 'Auto-Save Preferences', desc: 'Automatically save your conversion history and logs. Both are optional.', icon: Sparkles, targetId: 'tour-autosave-settings', settings: true },
    { title: 'Output Paths', desc: 'Choose where converted files are saved, with a separate folder for each file type.', icon: Folder, targetId: 'tour-output-paths', settings: true },
    { title: 'UI Scale', desc: 'Adjust the interface size to your preference. You can try the slider now.', icon: SlidersHorizontal, targetId: 'tour-ui-scale', settings: true },
    { title: 'Hardware Acceleration', desc: 'Select your preferred GPU for supported conversions.', icon: Monitor, targetId: 'tour-gpu-settings', settings: true },
    { title: 'Installed Dependencies', desc: 'Check the status of tools like FFmpeg and ImageMagick.', icon: HardDrive, targetId: 'tour-dependencies', settings: true },
    { title: 'Dependency Manager', desc: 'Repair or reinstall missing conversion tools when needed.', icon: Download, targetId: 'tour-dependency-manager', settings: true },
    { title: 'Archive', desc: 'Find your completed conversions and open their output folders.', icon: FolderArchive, targetId: 'tour-archive-button', settings: false },
    { title: 'Activity Logs', desc: 'See conversion details and error messages when something needs attention.', icon: ScrollText, targetId: 'tour-logs-button', settings: false },
    { title: 'Ready to Start!', desc: 'Drop your files, choose an output format, and convert. You can replay this tour any time.', icon: Sparkles, targetId: 'tour-dropzone', settings: false },
]
type Bounds = { x: number; y: number; width: number; height: number; vw: number; vh: number }
const tourEase = [0.22, 1, 0.36, 1] as const

export default function Onboarding({ onComplete }: OnboardingProps) {
    const [currentStepIndex, setCurrentStepIndex] = useState(0)
    const reducedMotion = useReducedMotion()
    const [bounds, setBounds] = useState<Bounds | null>(null)
    const setSettingsOpen = useAppStore(state => state.setSettingsOpen)
    const previousSettings = useRef(useAppStore.getState().isSettingsOpen)
    const previousFocus = useRef(document.activeElement as HTMLElement | null)
    const nextButton = useRef<HTMLButtonElement>(null)
    const cardHeight = 258
    const step = tourSteps[currentStepIndex]
    const Icon = step.icon
    const ready = bounds !== null
    const finish = useCallback(() => {
        setSettingsOpen(previousSettings.current)
        onComplete()
    }, [onComplete, setSettingsOpen])
    const next = useCallback(() => {
        if (currentStepIndex === tourSteps.length - 1) finish()
        else setCurrentStepIndex(value => value + 1)
    }, [currentStepIndex, finish])

    useEffect(() => {
        const wasOpen = previousSettings.current
        const focused = previousFocus.current
        return () => { setSettingsOpen(wasOpen); focused?.focus({ preventScroll: true }) }
    }, [setSettingsOpen])

    useEffect(() => {
        if (ready) nextButton.current?.focus({ preventScroll: true })
    }, [ready, currentStepIndex])

    useLayoutEffect(() => {
        let settling = step.settings && !useAppStore.getState().isSettingsOpen
        setSettingsOpen(step.settings)
        const target = document.getElementById(step.targetId)
        if (!target) return
        const scroller = target.closest<HTMLElement>('[data-settings-scroll]')
        const drawer = target.closest('[data-settings-drawer]')
        let frame = 0
        let disposed = false
        let aligned = false
        const measure = () => {
            frame = 0
            if (disposed || settling) return
            const rect = target.getBoundingClientRect()
            const viewport = scroller?.getBoundingClientRect()
            const zoom = Number.parseFloat(document.body.style.zoom) || 1
            const padding = step.settings ? 0 : 4
            const left = Math.max(4, rect.left - padding)
            const top = Math.max(4, rect.top - padding, viewport?.top ?? 0)
            const right = Math.min(window.innerWidth - 4, rect.right + padding)
            const bottom = Math.min(window.innerHeight - 4, rect.bottom + padding, viewport?.bottom ?? window.innerHeight)
            const value = { x: left / zoom, y: top / zoom, width: Math.max(0, right - left) / zoom, height: Math.max(0, bottom - top) / zoom, vw: window.innerWidth / zoom, vh: window.innerHeight / zoom }
            setBounds(previous => previous && Object.keys(value).every(key => Math.abs(previous[key as keyof Bounds] - value[key as keyof Bounds]) < 0.5) ? previous : value)
        }
        const schedule = () => { if (!frame) frame = requestAnimationFrame(measure) }
        const align = () => {
            if (scroller && !aligned) {
                aligned = true
                const zoom = Number.parseFloat(document.body.style.zoom) || 1
                const rect = target.getBoundingClientRect()
                const parent = scroller.getBoundingClientRect()
                // Scroll once, then reveal the highlight in its final position.
                // Smooth scrolling plus a trailing geometry animation caused the lag.
                scroller.scrollTop += (rect.top - parent.top - (parent.height - rect.height) / 2) / zoom
            }
            schedule()
        }
        const observer = new ResizeObserver(align)
        observer.observe(target)
        observer.observe(document.body)
        if (scroller) {
            observer.observe(scroller)
            for (const child of scroller.children) observer.observe(child)
        }
        window.addEventListener('resize', align)
        window.addEventListener('scroll', schedule, true)
        const settled = () => { settling = false; align() }
        drawer?.addEventListener('transitionend', settled)
        // Also covers reduced motion and a transition interrupted by a quick Next.
        const settleTimer = window.setTimeout(settled, 240)
        align()
        nextButton.current?.focus({ preventScroll: true })
        return () => {
            disposed = true
            cancelAnimationFrame(frame)
            window.clearTimeout(settleTimer)
            observer.disconnect()
            window.removeEventListener('resize', align)
            window.removeEventListener('scroll', schedule, true)
            drawer?.removeEventListener('transitionend', settled)
        }
    }, [step, setSettingsOpen])

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') { event.preventDefault(); finish() }
            if ((event.target as HTMLElement).closest('input, select, textarea')) return
            if (event.key === 'ArrowRight') { event.preventDefault(); next() }
            if (event.key === 'ArrowLeft') { event.preventDefault(); setCurrentStepIndex(value => Math.max(0, value - 1)) }
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
    }, [finish, next])

    const vw = bounds?.vw ?? window.innerWidth
    const vh = bounds?.vh ?? window.innerHeight
    const headerHeight = 40
    const width = Math.min(304, vw - 24)
    const left = bounds ? (step.settings ? bounds.x - width - 16 : bounds.x + bounds.width / 2 - width / 2) : 16
    const top = bounds ? (step.settings ? bounds.y + bounds.height / 2 - cardHeight / 2 : bounds.y + bounds.height + 16) : headerHeight + 16
    const cardX = Math.max(12, Math.min(left, vw - width - 12))
    const cardY = Math.max(headerHeight + 12, Math.min(top, vh - cardHeight - 12))
    const transition = reducedMotion ? { duration: 0 } : { type: 'tween' as const, duration: 0.42, ease: tourEase }

    // Keep the top 40px window titlebar (drag, minimize, maximize, close) unobstructed & clickable on every step.
    const inHeader = bounds !== null && bounds.y < headerHeight

    return (
        <div className="fixed inset-0 z-[5000] pointer-events-none" data-onboarding>
            {/* Crossfade two static spotlight cutouts below the titlebar; only opacity is composited. */}
            {bounds ? <>
                <AnimatePresence initial={false}>
                    <motion.div key={currentStepIndex} className="absolute inset-0" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: reducedMotion ? 0 : 0.2, ease: 'easeOut' }}>
                        {inHeader ? (
                            <div className="tour-shade" style={{ left: 0, right: 0, top: headerHeight, bottom: 0 }} />
                        ) : (
                            <>
                                <div className="tour-shade" style={{ left: 0, right: 0, top: headerHeight, height: Math.max(0, bounds.y - headerHeight) }} />
                                <div className="tour-shade" style={{ left: 0, top: bounds.y, width: bounds.x, height: bounds.height }} />
                                <div className="tour-shade" style={{ left: bounds.x + bounds.width, right: 0, top: bounds.y, height: bounds.height }} />
                                <div className="tour-shade" style={{ left: 0, right: 0, top: bounds.y + bounds.height, bottom: 0 }} />
                            </>
                        )}
                    </motion.div>
                </AnimatePresence>
                <motion.div initial={false} animate={{ x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }} transition={transition} className="tour-highlight" />
            </> : <div className="tour-shade" style={{ left: 0, right: 0, top: headerHeight, bottom: 0 }} />}
            <motion.section initial={false} animate={{ x: cardX, y: cardY }} transition={transition} role="dialog" aria-label="Quick tour" aria-describedby="tour-description"
                className="tour-card absolute pointer-events-auto bg-[#121212] p-5 rounded-xl shadow-2xl"
                style={{ width, height: Math.min(cardHeight, vh - 24), visibility: bounds ? 'visible' : 'hidden', overflowY: 'auto' }}>
                <div className="flex items-center justify-between mb-4">
                    <div className="w-9 h-9 rounded-lg bg-blue-500/15 flex items-center justify-center text-blue-400"><Icon className="w-4 h-4" /></div>
                    <button onClick={finish} aria-label="Skip tour" title="Skip tour (Esc)" className="p-2 text-neutral-500 hover:text-white rounded"><X size={16} /></button>
                </div>
                <div key={currentStepIndex} className="tour-copy">
                    <h3 className="text-sm font-semibold text-white mb-2">{step.title}</h3>
                    <p id="tour-description" className="text-xs text-neutral-400 leading-relaxed min-h-[54px]" aria-live="polite">{step.desc}</p>
                </div>
                <div className="flex gap-1 mt-4 mb-3" aria-label={`Step ${currentStepIndex + 1} of ${tourSteps.length}`}>{tourSteps.map((_, i) => <span key={i} className={`h-0.5 flex-1 rounded ${i <= currentStepIndex ? 'bg-blue-400' : 'bg-neutral-800'}`} />)}</div>
                <div className="flex items-center justify-between gap-2">
                    <button onClick={() => currentStepIndex === 0 ? finish() : setCurrentStepIndex(value => value - 1)} className="flex items-center gap-1.5 py-2 text-xs text-neutral-400 hover:text-white">{currentStepIndex === 0 ? 'Skip tour' : <><ArrowLeft size={12} /> Back</>}</button>
                    <span className="text-[10px] text-neutral-500">{currentStepIndex + 1} / {tourSteps.length}</span>
                    <button ref={nextButton} onClick={next} className="bg-white text-black hover:bg-neutral-200 px-3 py-2 rounded-md text-xs font-medium flex items-center gap-1.5">{currentStepIndex === tourSteps.length - 1 ? 'Get Started' : 'Next'}<ArrowRight size={12} /></button>
                </div>
            </motion.section>
        </div>
    )
}
