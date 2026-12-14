import { memo, useEffect, useRef, useState } from 'react'
import TaskCard from './TaskCard'
import type { Task } from '../store/appStore'

interface TaskListProps {
    tasks: Task[]
    onRemove: (id: string) => void
    onFormatChange: (id: string, format: string) => void
    onEditMetadata: (id: string) => void
}

const ROW_STRIDE = 100
const OVERSCAN = 8
const VIRTUALIZE_THRESHOLD = 30

const TaskRow = memo(function TaskRow({
    task,
    onRemove,
    onFormatChange,
    onEditMetadata,
}: Omit<TaskListProps, 'tasks'> & { task: Task }) {
    return (
        <TaskCard
            id={task.id}
            name={task.file.name}
            filePath={task.file.path}
            browserFile={task.file.browserFile}
            status={task.status}
            progress={task.progress}
            targetFormat={task.targetFormat}
            originalSize={task.originalSize}
            convertedSize={task.convertedSize}
            outputPath={task.outputPath}
            availableFormats={task.availableFormats}
            conversionError={task.error}
            onRemove={onRemove}
            onFormatChange={onFormatChange}
            onEditMetadata={onEditMetadata}
        />
    )
})

export default function TaskList({ tasks, onRemove, onFormatChange, onEditMetadata }: TaskListProps) {
    const scrollerRef = useRef<HTMLDivElement>(null)
    const [scrollTop, setScrollTop] = useState(0)
    const [viewportHeight, setViewportHeight] = useState(420)

    const shouldVirtualize = tasks.length > VIRTUALIZE_THRESHOLD

    useEffect(() => {
        const el = scrollerRef.current
        if (!el) return
        const updateHeight = () => {
            setViewportHeight(el.clientHeight || 420)
        }
        updateHeight()
        const observer = new ResizeObserver(updateHeight)
        observer.observe(el)
        return () => observer.disconnect()
    }, [shouldVirtualize])

    if (!shouldVirtualize) {
        return (
            <div
                ref={scrollerRef}
                className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden p-2.5 custom-scrollbar space-y-1.5"
            >
                {tasks.map(task => (
                    <TaskRow
                        key={task.id}
                        task={task}
                        onRemove={onRemove}
                        onFormatChange={onFormatChange}
                        onEditMetadata={onEditMetadata}
                    />
                ))}
            </div>
        )
    }

    const totalHeight = Math.max(0, tasks.length * ROW_STRIDE - 6)
    const startIndex = Math.max(0, Math.floor(scrollTop / ROW_STRIDE) - OVERSCAN)
    const endIndex = Math.min(
        tasks.length,
        Math.ceil((scrollTop + viewportHeight) / ROW_STRIDE) + OVERSCAN,
    )
    const visibleTasks = tasks.slice(startIndex, endIndex)
    const offsetY = startIndex * ROW_STRIDE

    return (
        <div
            ref={scrollerRef}
            onScroll={e => setScrollTop(e.currentTarget.scrollTop)}
            className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden p-2.5 custom-scrollbar"
        >
            <div className="relative w-full" style={{ height: totalHeight }}>
                <div
                    className="absolute inset-x-0 top-0 space-y-1.5 will-change-transform"
                    style={{ transform: `translate3d(0, ${offsetY}px, 0)` }}
                >
                    {visibleTasks.map(task => (
                        <TaskRow
                            key={task.id}
                            task={task}
                            onRemove={onRemove}
                            onFormatChange={onFormatChange}
                            onEditMetadata={onEditMetadata}
                        />
                    ))}
                </div>
            </div>
        </div>
    )
}
