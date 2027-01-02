import { Component } from 'react'
import type { ReactNode } from 'react'

/** Says what went wrong. Without it, one fault leaves an empty page. */
export class Crash extends Component<{ children: ReactNode }, { problem: string | null }> {
  override state = { problem: null as string | null }
  static getDerivedStateFromError(error: unknown) {
    return { problem: error instanceof Error ? error.message : String(error) }
  }
  override render() {
    if (this.state.problem === null) return this.props.children
    return (
      <div role="alert" className="glass mx-auto mt-12 max-w-md space-y-3 rounded-2xl p-6">
        <h1 className="text-lg font-semibold">This page stopped working</h1>
        <p>
          The desk itself goes on. Load the page again. If that does not help, this browser may be
          too old: update the phone, or send this text to whoever builds the app.
        </p>
        <p className="text-[13px] break-words text-soft">{this.state.problem}</p>
      </div>
    )
  }
}
