'use client';

import { ChangeEvent, DragEvent, useCallback, useEffect, useRef, useState } from 'react';
import Image from 'next/image';

import { useActionOwner } from '@/lib/action-owner';
import { adminMediaUrl, apiFetch, apiUpload, type UploadProgress } from '@/lib/client-api';
import type { TutorialMedia } from '@/lib/types';
import { Icon } from './icons';
import { Button, EmptyState, Spinner, formatDate } from './ui';

export function MediaView() {
  const [media, setMedia] = useState<TutorialMedia[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState<UploadProgress | null>(null);
  const [uploadName, setUploadName] = useState('');
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const actionControllerRef = useRef<AbortController | null>(null);
  const owner = useActionOwner();

  const load = useCallback(async (signal?: AbortSignal) => {
    const isCurrent = owner.captureLifetime();
    try {
      const result = await apiFetch<TutorialMedia[]>('tutorial-media', signal ? { signal } : {});
      if (!isCurrent()) return;
      setMedia([...result].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
    } catch (caught) {
      if (!isCurrent() || (caught instanceof DOMException && caught.name === 'AbortError')) return;
      setError(caught instanceof Error ? caught.message : 'Could not load media.');
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [owner]);

  useEffect(() => {
    const controller = new AbortController();
    // Data is applied only after the admin API request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(controller.signal);
    return () => {
      controller.abort();
      actionControllerRef.current?.abort();
      actionControllerRef.current = null;
    };
  }, [load]);

  async function upload(file?: File) {
    if (!file || uploading) return;
    if (!['image/jpeg', 'image/png'].includes(file.type)) { setError('Choose a JPEG or PNG image.'); return; }
    if (file.size <= 0) { setError('The selected image file is empty.'); return; }
    if (file.size > 4 * 1024 * 1024) { setError('Images must be 4 MiB or smaller.'); return; }
    const ticket = owner.acquire();
    if (!ticket) return;
    const controller = new AbortController();
    actionControllerRef.current = controller;
    setUploading(true);
    setUploadProgress({ loaded: 0, total: file.size, percent: 0 });
    setUploadName(file.name);
    setError('');
    setMessage('');
    const body = new FormData();
    body.append('file', file);
    try {
      await apiUpload(
        '/api/tutorial-media-upload',
        body,
        (progress) => { if (ticket.isCurrent()) setUploadProgress(progress); },
        controller.signal,
      );
      if (!ticket.isCurrent()) return;
      setMessage(`${file.name} uploaded and sanitized.`);
      await load(controller.signal);
    } catch (caught) {
      if (ticket.isCurrent() && !controller.signal.aborted) {
        setError(caught instanceof Error ? caught.message : 'Upload failed.');
      }
    } finally {
      if (actionControllerRef.current === controller) actionControllerRef.current = null;
      if (owner.release(ticket)) {
        setUploading(false);
        setUploadProgress(null);
        setUploadName('');
        if (inputRef.current) inputRef.current.value = '';
      }
    }
  }

  async function remove(item: TutorialMedia) {
    if (deletingId !== null || uploading || owner.isLocked()) return;
    if (!window.confirm(`Delete media ${item.id}? Referenced media cannot be deleted.`)) return;
    const ticket = owner.acquire();
    if (!ticket) return;
    const controller = new AbortController();
    actionControllerRef.current = controller;
    setDeletingId(item.id);
    setError('');
    setMessage('');
    try {
      await apiFetch(`tutorial-media/${item.id}`, { method: 'DELETE', signal: controller.signal });
      if (!ticket.isCurrent()) return;
      setMessage('Media deleted.');
      await load(controller.signal);
    } catch (caught) {
      if (ticket.isCurrent() && !controller.signal.aborted) {
        setError(caught instanceof Error ? caught.message : 'Could not delete media.');
      }
    } finally {
      if (actionControllerRef.current === controller) actionControllerRef.current = null;
      if (owner.release(ticket)) setDeletingId(null);
    }
  }

  function drop(event: DragEvent) { event.preventDefault(); setDragging(false); void upload(event.dataTransfer.files[0]); }
  function choose(event: ChangeEvent<HTMLInputElement>) { void upload(event.target.files?.[0]); }

  return (
    <div className="view-stack">
      <section className="view-heading"><div><span className="eyebrow"><Icon name="media" /> VISUAL LIBRARY</span><h2>Every screen, ready for every guide.</h2><p>Upload sanitized JPEG or PNG screenshots, then assign them as default, English, Arabic, light, or dark variants.</p></div><Button tone="primary" icon="upload" onClick={() => inputRef.current?.click()} disabled={uploading}>{uploading ? uploadProgress?.percent === 100 ? 'Processing…' : `Uploading ${uploadProgress?.percent ?? 0}%` : 'Upload media'}</Button></section>
      <input ref={inputRef} className="visually-hidden" type="file" accept="image/jpeg,image/png" onChange={choose} />
      {message ? <div className="notice notice-success"><Icon name="check" />{message}</div> : null}
      {error ? <div className="notice notice-error" role="alert">{error}</div> : null}
      <section className={`upload-zone${dragging ? ' dragging' : ''}${uploading ? ' uploading' : ''}`} onDragEnter={(event) => { event.preventDefault(); if (!uploading) setDragging(true); }} onDragOver={(event) => event.preventDefault()} onDragLeave={() => setDragging(false)} onDrop={drop}>
        <span><Icon name="upload" /></span><div><strong>{uploading ? uploadName : 'Drop a screenshot here'}</strong><p>{uploading ? uploadProgress?.percent === 100 ? 'Upload complete · sanitizing and saving the image' : 'Uploading securely to Kira' : 'JPEG or PNG · maximum 4 MiB · maximum 4096 × 4096'}</p></div><Button onClick={() => inputRef.current?.click()} disabled={uploading}>Browse files</Button>
        {uploading && uploadProgress ? <div className={`upload-progress${uploadProgress.percent === 100 ? ' processing' : ''}`} role="status" aria-live="polite">
          <div><strong>{uploadProgress.percent === 100 ? 'Processing image…' : 'Uploading…'}</strong><span>{uploadProgress.percent}%</span></div>
          <progress max="100" value={uploadProgress.percent} aria-label={`Upload progress: ${uploadProgress.percent}%`}>{uploadProgress.percent}%</progress>
        </div> : null}
      </section>
      <section className="panel media-panel">
        <div className="panel-heading"><div><span>{media.length} ASSETS</span><h3>Screenshot library</h3></div><p>{media.filter((item) => item.published).length} currently published</p></div>
        {loading ? <Spinner label="Loading media" /> : media.length ? <div className="media-grid">{media.map((item) => (
          <article key={item.id} className="media-card">
            <div className="media-preview"><Image src={adminMediaUrl(item.id)} alt="Tutorial media preview" width={item.width} height={item.height} unoptimized /><span className={item.published ? 'media-live' : 'media-draft'}>{item.published ? 'IN USE' : 'AVAILABLE'}</span></div>
            <div className="media-info"><div><strong>{item.width} × {item.height}</strong><span>{item.contentType.replace('image/', '').toUpperCase()} · {(item.byteSize / 1024).toFixed(0)} KB</span></div><code title={item.id}>{item.id.slice(0, 8)}</code></div>
            <div className="media-foot"><small>{formatDate(item.createdAt)}</small><button type="button" disabled={deletingId !== null || uploading} onClick={() => void remove(item)} title="Delete media" aria-label={`Delete media ${item.id.slice(0, 8)}`}><Icon name="trash" /></button></div>
          </article>
        ))}</div> : <EmptyState icon="media" title="No screenshots yet" copy="Upload the first visual asset for your tutorial library." action={<Button tone="primary" icon="upload" onClick={() => inputRef.current?.click()}>Upload media</Button>} />}
      </section>
    </div>
  );
}
