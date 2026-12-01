'use client';

import React from 'react';
import { ExternalLink, PlayCircle } from 'lucide-react';

type ParsedVideo =
  | { kind: 'youtube'; embedUrl: string; isVertical: boolean }
  | { kind: 'instagram'; embedUrl: string }
  | { kind: 'direct'; src: string }
  | { kind: 'link'; href: string };

function parseTutorialVideoUrl(rawUrl: string): ParsedVideo | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  const host = parsed.hostname.replace(/^www\./i, '').toLowerCase();
  const path = parsed.pathname;

  // YouTube (watch, youtu.be, shorts, embed)
  if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtu.be') {
    let videoId = '';
    let isVertical = false;
    if (host === 'youtu.be') {
      videoId = path.split('/').filter(Boolean)[0] || '';
    } else if (path.startsWith('/shorts/')) {
      videoId = path.split('/')[2] || '';
      isVertical = true;
    } else if (path.startsWith('/embed/')) {
      videoId = path.split('/')[2] || '';
    } else {
      videoId = parsed.searchParams.get('v') || '';
    }
    const cleanId = videoId.replace(/[^a-zA-Z0-9_-]/g, '');
    if (cleanId) {
      return {
        kind: 'youtube',
        embedUrl: `https://www.youtube.com/embed/${cleanId}?rel=0`,
        isVertical,
      };
    }
  }

  // Instagram (reel, p, tv)
  if (host === 'instagram.com') {
    const match = path.match(/^\/(reel|reels|p|tv)\/([a-zA-Z0-9_-]+)/i);
    if (match) {
      const kindSeg = match[1].toLowerCase() === 'reels' ? 'reel' : match[1].toLowerCase();
      return {
        kind: 'instagram',
        embedUrl: `https://www.instagram.com/${kindSeg}/${match[2]}/embed`,
      };
    }
  }

  // Direct video files
  if (/\.(mp4|webm|mov|m4v)(\?.*)?$/i.test(path)) {
    return { kind: 'direct', src: trimmed };
  }

  return { kind: 'link', href: trimmed };
}

export function InstallationVideoEmbed({
  url,
  buttonLabel = 'Watch Video Tutorial',
}: {
  url: string;
  buttonLabel?: string;
}) {
  const parsed = parseTutorialVideoUrl(url);
  if (!parsed) return null;

  return (
    <div style={{ marginTop: '12px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
      {parsed.kind === 'youtube' && (
        <div
          style={{
            position: 'relative',
            width: '100%',
            maxWidth: parsed.isVertical ? '320px' : '640px',
            aspectRatio: parsed.isVertical ? '9 / 16' : '16 / 9',
            borderRadius: '12px',
            overflow: 'hidden',
            border: '1px solid rgba(0, 0, 0, 0.1)',
            background: '#000',
          }}
        >
          <iframe
            src={parsed.embedUrl}
            title="Installation Video Tutorial"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            loading="lazy"
            style={{ width: '100%', height: '100%', border: 0 }}
          />
        </div>
      )}

      {parsed.kind === 'instagram' && (
        <div
          style={{
            width: '100%',
            maxWidth: '380px',
            height: '520px',
            borderRadius: '12px',
            overflow: 'hidden',
            border: '1px solid rgba(0, 0, 0, 0.1)',
            background: '#fff',
          }}
        >
          <iframe
            src={parsed.embedUrl}
            title="Instagram Reel Installation Tutorial"
            allowFullScreen
            loading="lazy"
            style={{ width: '100%', height: '100%', border: 0 }}
          />
        </div>
      )}

      {parsed.kind === 'direct' && (
        <video
          src={parsed.src}
          controls
          playsInline
          preload="metadata"
          style={{
            width: '100%',
            maxWidth: '640px',
            borderRadius: '12px',
            border: '1px solid rgba(0, 0, 0, 0.1)',
            background: '#000',
          }}
        />
      )}

      <div>
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="ps-install-video-btn"
          style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
        >
          <PlayCircle size={15} />
          <span>{buttonLabel}</span>
          <ExternalLink size={12} />
        </a>
      </div>
    </div>
  );
}
