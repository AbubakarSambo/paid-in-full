import * as React from 'react'
import { Input, type InputProps } from '@/components/ui/input'
import { cn } from '@/lib/utils'

const CAN_MASK = typeof CSS !== 'undefined' && CSS.supports('-webkit-text-security', 'disc')

/**
 * A masked box for a disbursement PIN. A `type="password"` field makes browsers treat it as a sign-in:
 * they offer saved logins and put the email into the field before it. Where the browser can mask a text
 * field, use that instead.
 */
export const PinInput = React.forwardRef<HTMLInputElement, Omit<InputProps, 'type'>>(({ className, ...props }, ref) => (
  <Input
    ref={ref}
    type={CAN_MASK ? 'text' : 'password'}
    inputMode="numeric"
    autoComplete={CAN_MASK ? 'off' : 'new-password'}
    spellCheck={false}
    data-1p-ignore
    data-lpignore="true"
    data-bwignore="true"
    className={cn(CAN_MASK && '[-webkit-text-security:disc]', className)}
    {...props}
  />
))
PinInput.displayName = 'PinInput'
