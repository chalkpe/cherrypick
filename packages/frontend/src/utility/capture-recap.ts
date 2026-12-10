/*
 * SPDX-FileCopyrightText: noridev and cherrypick-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { getProxiedImageUrl } from '@/utility/media-proxy.js';

async function freezeImage(url: string, width: number, height: number) {
	const image = new Image();
	image.crossOrigin = 'anonymous';
	image.src = url;
	await image.decode();
	const canvas = window.document.createElement('canvas');
	const scale = Math.min(1, Math.max(width / image.naturalWidth, height / image.naturalHeight));
	canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
	canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
	canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
	return canvas.toDataURL('image/png');
}

export async function captureRecap(card: HTMLElement): Promise<Blob> {
	const { getFontEmbedCSS, toSvg } = await import('html-to-image');
	await window.document.fonts.ready;
	await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
	const placeholder = await freezeImage('/client-assets/dummy.png', 128, 128);
	await Promise.all(Array.from(card.querySelectorAll('img'), async image => {
		const source = image.currentSrc || image.src;
		const url = new URL(source || '/client-assets/dummy.png', window.location.href);
		const rect = image.getBoundingClientRect();
		const localUrl = url.origin === window.location.origin ? url.href : getProxiedImageUrl(url.href, undefined, true);
		const data = await freezeImage(localUrl, Math.max(rect.width * 2, 128), Math.max(rect.height * 2, 128))
			.catch(() => placeholder);
		image.removeAttribute('srcset');
		image.src = data;
		await image.decode();
	}));
	// The theme declares multiple CJK families and weights. Embedding every fallback
	// face can exceed WebKit's SVG decoder limit even on a short card.
	const fontCSS = new CSSStyleSheet();
	fontCSS.replaceSync(await getFontEmbedCSS(card, { preferredFontFormat: 'woff2' }));
	const family = (name: string) => name.replace(/['"]/g, '').trim().toLowerCase();
	const loaded = Array.from(window.document.fonts).filter(face => face.status === 'loaded');
	const fontEmbedCSS = Array.from(fontCSS.cssRules).filter(rule => {
		if (!(rule instanceof CSSFontFaceRule)) return false;
		const style = rule.style;
		return loaded.some(face => family(face.family) === family(style.fontFamily) &&
			face.weight === (style.fontWeight || 'normal') && face.style === (style.fontStyle || 'normal'));
	}).map(rule => rule.cssText).join('\n');
	const svg = new Image();
	svg.src = await toSvg(card, { fontEmbedCSS, imagePlaceholder: placeholder });
	await svg.decode();
	const canvas = window.document.createElement('canvas');
	canvas.width = 1080;
	canvas.height = Math.ceil(card.getBoundingClientRect().height * 2);
	const ctx = canvas.getContext('2d')!;
	// WebKit decodes resources inside SVG foreignObject during its first paint.
	// Keep the same SVG alive for the next paint before reading pixels back.
	const paint = () => ctx.drawImage(svg, 0, 0, canvas.width, canvas.height);
	paint();
	await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
	paint();
	return await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => {
		if (blob) resolve(blob);
		else reject(new Error('PNG encoding failed'));
	}, 'image/png'));
}
