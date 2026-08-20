import { useEffect, useMemo, useState } from 'react'
import { AnimatePresence } from 'framer-motion'
import { ChevronDown } from 'lucide-react'
import type { Task } from '../store/appStore'
import TaskCard from './TaskCard'

interface TaskListProps {
    tasks: Task[]
    onRemove: (id: string) => void
    onFormatChange: (id: string, format: string) => void
    onEditMetadata: (id: string) => void
}

const PAGE_SIZE = 80

export default function TaskList({ tasks, onRemove, onFormatChange, onEditMetadata }: TaskListProps) {
    const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)
    const visibleTasks = useMemo(() => tasks.slice(0, visibleCount), [tasks, visibleCount])

    useEffect(() => {
        if (tasks.length === 0) setVisibleCount(PAGE_SIZE)
    }, [tasks.length])

    const remaining = Math.max(0, tasks.length - visibleTasks.length)

    return (
        <div className="flex-1 overflow-y-auto p-2.5 custom-scrollbar sm:p-3">
            <div className="space-y-2">
                <AnimatePresence initial={false}>
                    {visibleTasks.map(task => (
                        <TaskCard
                            key={task.id}
                            task={task}
                            onRemove={onRemove}
                            onFormatChange={onFormatChange}
                            onEditMetadata={onEditMetadata}
                        />
                    ))}
                </AnimatePresence>

                {remaining > 0 && (
                    <button
                        type="button"
                        onClick={() => setVisibleCount(count => count + PAGE_SIZE)}
                        className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-white/[0.08] bg-white/[0.02] py-3 text-xs text-white/35 transition-colors hover:border-white/[0.14] hover:bg-white/[0.04] hover:text-white/60"
                    >
                        <ChevronDown className="h-3.5 w-3.5" />
                        Show {Math.min(PAGE_SIZE, remaining)} more
                        <span className="text-white/20">({remaining} remaining)</span>
                    </button>
                )}
            </div>
        </div>
    )
}
