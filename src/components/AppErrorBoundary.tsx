import { Component, type ReactNode } from 'react'

export default class AppErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
    state = { failed: false }
    static getDerivedStateFromError() { return { failed: true } }
    componentDidCatch(error: Error) { console.error('Shift could not render:', error) }
    render() {
        if (!this.state.failed) return this.props.children
        return <main className="h-full flex items-center justify-center p-8 bg-[#0a0a0a] text-white">
            <div className="max-w-sm space-y-4" role="alert">
                <h1 className="text-lg font-semibold">Shift couldn’t display this screen</h1>
                <p className="text-sm text-neutral-400">Reload the app to try again. Files already saved on disk are unaffected.</p>
                <button className="rounded-md bg-white px-4 py-2 text-sm text-black" onClick={() => location.reload()}>Reload app</button>
            </div>
        </main>
    }
}
