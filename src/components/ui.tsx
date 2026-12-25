'use client';

import { Fragment, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from 'react';

import { Icon, type IconName } from './icons';

export function Button({ children, className, icon, tone = 'default', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { icon?: IconName; tone?: 'default' | 'primary' | 'danger' | 'quiet' }) {
  return <button className={className ? `button button-${tone} ${className}` : `button button-${tone}`} {...props}>{icon ? <Icon name={icon} /> : null}<span>{children}</span></button>;
}

export function Field({ label, hint, children, wide = false }: { label: string; hint?: string; children: ReactNode; wide?: boolean }) {
  return <label className={`field${wide ? ' field-wide' : ''}`}><span>{label}</span>{children}{hint ? <small>{hint}</small> : null}</label>;
}

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={className ? `input ${className}` : 'input'} {...props} />;
}

export function Textarea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={className ? `input textarea ${className}` : 'input textarea'} {...props} />;
}

export function StatusBadge({ status }: { status: string }) {
  const className = status.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return <span className={`status status-${className}`}><i />{status}</span>;
}

export function EmptyState({ icon, title, copy, action }: { icon: IconName; title: string; copy: string; action?: ReactNode }) {
  return <div className="empty-state"><span><Icon name={icon} /></span><h3>{title}</h3><p>{copy}</p>{action}</div>;
}

export function Spinner({ label = 'Loading' }: { label?: string }) {
  return <div className="spinner-wrap"><i className="spinner" /><span>{label}</span></div>;
}

export function formatActionName(action: string): ReactNode {
  const parts = action.split('_');
  if (parts.length <= 1) return action;
  return parts.map((part, index) => (
    <Fragment key={index}>{index > 0 ? <>{'_'}<wbr /></> : null}{part}</Fragment>
  ));
}

export function formatDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}
