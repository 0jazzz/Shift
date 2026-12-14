import { Component, type ReactNode } from 'react'

export default class AppErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean; error: string | null }> {
    state = { failed: false, error: null as string | null }
    static getDerivedStateFromError(error: Error) {
        return { failed: true, error: error?.message || String(error) }
    }
    componentDidCatch(error: Error) { console.error('Shift could not render:', error) }
    render() {
        if (!this.state.failed) return this.props.children
        return <main className="h-full flex items-center justify-center p-8 bg-[#0a0a0a] text-white">
            <div className="max-w-sm space-y-4" role="alert">
                <h1 className="text-lg font-semibold">Shift couldn’t display this screen</h1>
                <p className="text-sm text-neutral-400">Reload the app to try again. Files already saved on disk are unaffected.</p>
                {import.meta.env.DEV && this.state.error && (
                    <pre className="text-xs font-mono text-red-400 bg-[#141414] border border-[#262626] rounded p-2.5 overflow-auto max-h-32 whitespace-pre-wrap break-words">
                        {this.state.error}
                    </pre>
                )}
                <button
                    className="rounded-md bg-white px-4 py-2 text-sm text-black"
                    onClick={() => {
                        this.setState({ failed: false, error: null })
                        if (import.meta.env.DEV) {
                            window.location.replace(`${window.location.origin}/?r=${Date.now()}`)
                        } else {
                            window.location.reload()
                        }
                    }}
                >
                    Reload app
                </button>
            </div>
        </main>
    }
}
