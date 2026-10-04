import { memo } from 'react'
import TaskCard from './TaskCard'
import type { Task } from '../store/appStore'

interface TaskListProps {
    tasks: Task[]
    onRemove: (id: string) => void
    onFormatChange: (id: string, format: string) => void
    onEditMetadata: (id: string) => void
}

// A progress update only rerenders the affected file, not every thumbnail.
const TaskRow = memo(function TaskRow({ task, onRemove, onFormatChange, onEditMetadata }: Omit<TaskListProps, 'tasks'> & { task: Task }) {
    return <TaskCard id={task.id} name={task.file.name} filePath={task.file.path} browserFile={task.file.browserFile}
        status={task.status} progress={task.progress} targetFormat={task.targetFormat}
        originalSize={task.originalSize} convertedSize={task.convertedSize}
        outputPath={task.outputPath} availableFormats={task.availableFormats}
        onRemove={() => onRemove(task.id)} onFormatChange={format => onFormatChange(task.id, format)}
        onEditMetadata={() => onEditMetadata(task.id)} />
})

export default function TaskList({ tasks, ...actions }: TaskListProps) {
    return (
        <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden p-3 custom-scrollbar flex flex-col gap-3">
            <div className="space-y-3">
                {tasks.slice(0, 100).map(task => <TaskRow key={task.id} task={task} {...actions} />)}
            </div>
            {tasks.length > 100 && <div className="text-center py-3 text-neutral-500 text-xs">+ {tasks.length - 100} more files in queue</div>}
        </div>
    )
}
