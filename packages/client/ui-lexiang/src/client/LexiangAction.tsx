/**
 * Sidebar footer action: a "乐" icon beside Settings that opens the Lexiang
 * drawer. Keeps its own open state; the drawer mounts only while open.
 * @module @deepseek-ai/dsh-client-ui-lexiang/client
 */

import { useState } from 'react'
import type { LexiangActionProps } from './slots.ts'
import { LexiangPanel } from './LexiangPanel.tsx'

/** The footer action row (icon-only in the rail, icon + label when wide). */
export function LexiangAction(props: LexiangActionProps): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const toggle = (): void => { setOpen(value => !value) }
  return (
    <>
      <button
        type="button"
        title={props.t('action.title')}
        onClick={toggle}
        style={{
          border: 0,
          background: open ? 'rgb(43 107 255 / 0.15)' : 'transparent',
          cursor: 'pointer',
          color: 'inherit',
          borderRadius: 7,
          padding: props.wide ? '5px 10px' : '5px',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 8,
          fontSize: 13,
          width: props.wide ? '100%' : undefined,
        }}
      >
        <span style={{ fontWeight: 700, fontSize: 13, lineHeight: 1 }}>乐</span>
        {props.wide && <span style={{ opacity: 0.75 }}>{props.t('action.title')}</span>}
      </button>
      {open && (
        <LexiangPanel
          close={() => { setOpen(false) }}
          openLink={props.openLink}
          askAgent={props.askAgent}
          controller={props.controller}
          t={props.t}
        />
      )}
    </>
  )
}

export default LexiangAction
