/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { reactive, readonly } from 'vue';
import * as Misskey from 'cherrypick-js';
import { apiUrl, url } from '@@/js/config.js';
import { $i } from '@/i.js';
import { instance } from '@/instance.js';
import type { AudioCaptureOptions, DisconnectReason, LocalAudioTrack, LocalParticipant, LocalTrack, LocalTrackPublication, Participant, RemoteParticipant, RemoteTrack, RemoteTrackPublication, Room, RoomConnectOptions, Track, TrackPublication, VideoPreset } from 'livekit-client';
import { misskeyApi } from '@/utility/misskey-api.js';
import { isApiError } from '@/utility/api-error.js';
import * as os from '@/os.js';
import { i18n } from '@/i18n.js';
import { prefer } from '@/preferences.js';
import { userNameForLabel } from '@/filters/user.js';
import { createRecordingSegments, recordingSegmentBytes } from '@/utility/recording-recorder.js';
import { MAX_VOLUME, VoiceBoost, detectPlatform } from '@/utility/voice-boost.js';

export type VoiceCallStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting';

// 参加者の声と共有画面の音声は、音量を別々に持つ
const VOLUME_PREFERENCES = {
	voice: 'voiceCall.participantVolumes',
	screenShare: 'voiceCall.screenShareVolumes',
} as const;

export type ParticipantAudio = keyof typeof VOLUME_PREFERENCES;

type LiveKit = typeof import('livekit-client');

const state = reactive({
	status: 'idle' as VoiceCallStatus,
	room: null as Misskey.entities.ChatRoom | null,
	mediaProvider: null as string | null,
	micEnabled: false,
	deafened: false,
	audioBlocked: false,
	speakingIdentities: [] as string[],
	localSpeaking: false,
	screenSharing: false,
	screenShareIdentities: [] as string[],
	// 見ている共有画面 (見始めた順)。いくつでも同時に見られる
	watchingIdentities: [] as string[],
	// 通話の録画 (声と画面)。録画中は参加者に知らせる
	recording: false,
	recordingStarting: false,
	recordingStartedAt: null as number | null,
	// ルームの持ち主が録画を許しているか (既定では許さない)
	recordingAllowed: false,
});

/** 現在の通話の状態。書き換えは下の関数経由で行う */
export const voiceCall = readonly(state);

let livekit: LiveKit | null = null;
let current: Room | null = null;
let screenShareLimits: Misskey.entities.ChatRoomsVoiceJoinResponse['screenShareLimits'] = undefined;
let pendingScreenShare: { room: Room; promise: Promise<void> } | null = null;
let joinAttempt = 0;
const ICE_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;
const ICE_REFRESH_STALE_MS = 60 * 60 * 1000;
const ICE_REFRESH_RETRY_MS = 60 * 1000;
type IceRefresh = { room: Room; roomId: string; url: string; mediaProvider: string; lastSuccess: number; retryDelay: number; timer: number | null; inFlight: boolean; iceServers: RTCIceServer[] };
let iceRefresh: IceRefresh | null = null;

// 他のサーバーのルームの通話では、このサーバーが覚える参加の記録 (24 時間) を、状態が変わらないままでも切らさないよう、通話のあいだ現在の状態を送り直す
const REMOTE_JOIN_REPORT_INTERVAL_MS = 6 * 60 * 60 * 1000;
let remoteJoinReportTimer: number | null = null;

function stopRemoteJoinReport(): void {
	if (remoteJoinReportTimer != null) window.clearTimeout(remoteJoinReportTimer);
	remoteJoinReportTimer = null;
}

function startRemoteJoinReport(room: Room, chatRoom: Misskey.entities.ChatRoom): void {
	stopRemoteJoinReport();
	if (chatRoom.owner?.host == null) return;
	const schedule = () => {
		remoteJoinReportTimer = window.setTimeout(() => {
			remoteJoinReportTimer = null;
			if (current !== room) return;
			reportStatus(room, true);
			schedule();
		}, REMOTE_JOIN_REPORT_INTERVAL_MS);
	};
	schedule();
}

function stopIceRefresh(): void {
	if (iceRefresh?.timer != null) window.clearTimeout(iceRefresh.timer);
	iceRefresh = null;
}

function scheduleIceRefresh(refresh: IceRefresh, delay: number): void {
	if (iceRefresh !== refresh || current !== refresh.room) return;
	if (refresh.timer != null) window.clearTimeout(refresh.timer);
	refresh.timer = window.setTimeout(() => { refresh.timer = null; void refreshIceServers(refresh); }, delay);
}

async function refreshIceServers(refresh: IceRefresh): Promise<void> {
	if (iceRefresh !== refresh || current !== refresh.room || refresh.inFlight) return;
	refresh.inFlight = true;
	let nextDelay = refresh.retryDelay;
	try {
		const credentials = await misskeyApi('chat/rooms/voice/join', { roomId: refresh.roomId });
		if (iceRefresh !== refresh || current !== refresh.room) return;
		if (credentials.url !== refresh.url || (credentials.mediaProvider ?? new URL(credentials.url).origin) !== refresh.mediaProvider) { stopIceRefresh(); return; }
		if (credentials.iceServers == null || !credentials.token) throw new Error('ICE refresh unavailable');
		const iceServers = credentials.iceServers;
		const engine = refresh.room.engine;
		const changed = JSON.stringify(iceServers) !== JSON.stringify(refresh.iceServers);
		if (changed) {
			// livekit-client 2.23 has no public RTC configuration updater. Preserve each
			// peer's current policy (including server-forced relay) while changing only ICE.
			const manager = engine.pcManager;
			for (const transport of [manager?.publisher, manager?.subscriber]) {
				const pc = (transport as unknown as { _pc?: RTCPeerConnection } | undefined)?._pc;
				if (pc && pc.connectionState !== 'closed') pc.setConfiguration({ ...pc.getConfiguration(), iceServers });
			}
			engine.rtcConfig.iceServers = iceServers;
		}
		// LiveKit normally refreshes its own token. Use the freshly authorized token
		// only when a reconnect is needed, so a short token does not replace its longer one.
		if (changed || state.status === 'reconnecting') (engine as unknown as { token: string }).token = credentials.token;
		if (changed) {
			const manager = engine.pcManager;
			// A live relay allocation can outlast its credentials. Refresh both publisher
			// and subscriber through LiveKit's reconnect path before those credentials expire.
			if (state.status === 'reconnecting' && manager) await manager.triggerIceRestart();
			else if (state.status === 'connected') engine.reconnect();
			refresh.iceServers = iceServers;
		}
		refresh.lastSuccess = Date.now(); refresh.retryDelay = ICE_REFRESH_RETRY_MS; nextDelay = ICE_REFRESH_INTERVAL_MS;
	} catch {
		refresh.retryDelay = Math.min(refresh.retryDelay * 2, 60 * 60 * 1000);
	} finally {
		refresh.inFlight = false;
		scheduleIceRefresh(refresh, nextDelay);
	}
}

function startIceRefresh(room: Room, roomId: string, credentials: Misskey.entities.ChatRoomsVoiceJoinResponse): void {
	stopIceRefresh();
	const iceServers = credentials.iceServers;
	if (!iceServers?.some(server => server.urls.some(value => /^turns?:/i.test(value)))) return;
	iceRefresh = { room, roomId, url: credentials.url, mediaProvider: credentials.mediaProvider ?? new URL(credentials.url).origin, lastSuccess: Date.now(), retryDelay: ICE_REFRESH_RETRY_MS, timer: null, inFlight: false, iceServers };
	scheduleIceRefresh(iceRefresh, ICE_REFRESH_INTERVAL_MS);
}

let stopLocalMeter: (() => void) | null = null;
let localMeterContext: BaseAudioContext | null = null;
// 測れなかったトラックは測り直さない。createAudioAnalyser は途中で失敗すると作った AudioContext を閉じずに投げるので、
// 切り替えのたびに測り直すと閉じられない AudioContext が溜まっていく。作り直されたトラックは別のものなので、また測ってみる
const unmeterableTracks = new WeakSet<MediaStreamTrack>();
let watchedMicrophoneTrack: LocalAudioTrack | null = null;
let unwatchMicrophoneTrack: (() => void) | null = null;
type VoiceStatusReport = Misskey.Endpoints['chat/rooms/voice/status']['req'];
type StatusDelivery = {
	room: Room;
	latest: VoiceStatusReport;
	pending: VoiceStatusReport | null;
	sending: boolean;
	retryDelay: number;
	timer: number | null;
	stopped: boolean;
	// 녹음 시작 승인을 기다리는 쪽. 녹음 보고가 수락되거나 영구 거절되면 알려 준다
	approval: { resolve: () => void; reject: (err: unknown) => void } | null;
};
let statusDelivery: StatusDelivery | null = null;
// スピーカーを切り替えた回数。マイクを入れるのを待つあいだに切り替えられたかを見分ける
let deafenRevision = 0;

// record the whole call as one file: a single recorder mixes every voice and, when present, the shared screens
type RecordingUploadReason = 'noFreeSpace' | 'tooLarge' | 'network' | null;
// 업로드된 임시 조각 원본. 변환 단계에서 순서대로 이어 붙여 최종 파일 하나를 만들고 지운다.
type RecordingPartRef = { fileId: string; url: string | null; name: string; index: number };
// 드라이브에 못 올라가 서버의 녹화 전용 임시 보관에 있는 조각. 변환가 드라이브 조각과 함께 이어 붙인다.
type RecordingTempPartRef = { partId: string; name: string; index: number };
// 드라이브 파일 한도를 넘은 최종 파일의 임시 내려받기. 본인만 한 번 받을 수 있다.
type RecordingDownloadRef = { id: string; name: string; size: number; reason: 'noFreeSpace' | 'tooLarge' };
// 저장에 실패한 녹화 전체. 올라간 조각은 드라이브에, 못 올린 조각은 blob으로 남겨 재시도·기기 저장·버리기를 제공한다.
type FailedRecording = {
	reason: RecordingUploadReason;
	uploaded: RecordingPartRef[];
	pending: { blob: Blob; name: string; index: number }[];
	ext: string;
};

class RecordingUploadError extends Error {
	constructor(public reason: RecordingUploadReason) {
		super('Failed to save or convert the recording');
	}
}
/**
 * 一回の録画。通話の状態 (state.room) とは別に持ち、通話が終わって状態が片付いた後に届く最後の部分も同じ録画として保存する
 */
type RecordingSession = {
	roomId: string;
	// 같은 녹화의 변환 재시도는 같은 requestId를 쓴다. 응답을 잃어도 서버가 이전 결과를 돌려준다.
	requestId: string;
	uploads: Promise<boolean>[];
	failed: FailedRecording[];
	stopping: boolean;
	micRevision: number;
	// 올라간 임시 조각들. 녹화가 끝나면 순서대로 이어 붙여 변환한다.
	parts: RecordingPartRef[];
	// 드라이브에 못 올려 녹화 전용 임시 보관에 올린 조각들.
	tempParts: RecordingTempPartRef[];
	failedUploads: { blob: Blob; name: string; index: number; reason: RecordingUploadReason }[];
	hasVideo: boolean;
	folderId: string | null;
	folderName: string | null;
	// 한도 초과로 드라이브 대신 임시 보관된 최종 파일. 기기 저장은 이 한 파일을 받는다.
	pendingDownload: RecordingDownloadRef | null;
	name: string;
	ext: string;
};
type RecordingPart = {
	stop: () => void;
};
let recordingPart: RecordingPart | null = null;
let recordingSession: RecordingSession | null = null;
// サーバーが録画を受け付けるのを待っているあいだ。二重に始めない
let recordingStarting: object | null = null;
let recordingContext: AudioContext | null = null;
let recordingMicBus: GainNode | null = null;
let recordingMixedDest: MediaStreamAudioDestinationNode | null = null;
let recordingConversions: Promise<void> = Promise.resolve();
let recordingRawMicStream: MediaStream | null = null;
const recordingSources = new Map<MediaStreamTrack, { source: MediaStreamAudioSourceNode; kind: 'mic' | 'others' }>();
let recordingCanvas: HTMLCanvasElement | null = null;
let recordingCanvasStream: MediaStream | null = null;
let recordingCanvasTimer: number | null = null;
const recordingVideos = new Map<MediaStreamTrack, { element: HTMLVideoElement; screen: boolean }>();

function recordingMimeType(): string | undefined {
	if (typeof MediaRecorder === 'undefined') return undefined;
	return ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'].find(type => MediaRecorder.isTypeSupported(type));
}

function recordingVideoMimeType(): string | undefined {
	if (typeof MediaRecorder === 'undefined') return undefined;
	return ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'].find(type => MediaRecorder.isTypeSupported(type));
}

function addRecordingVideo(track: MediaStreamTrack, screen: boolean): void {
	// this runs on every share, not only while recording
	if (recordingSession?.stopping !== false || recordingContext == null) return;
	if (recordingVideos.has(track)) {
		// 준비 구간 동안 이미 등록된 트랙도 캔버스가 생긴 뒤에는 영상 여부를 다시 확정한다.
		markRecordingVideo();
		return;
	}
	if (screen) {
		try { track.contentHint = 'detail'; } catch { /* not supported */ }
	}
	const element = window.document.createElement('video');
	element.muted = true;
	element.playsInline = true;
	element.srcObject = new MediaStream([track]);
	void element.play().catch(() => {});
	recordingVideos.set(track, { element, screen });
	watchRecordingVideo(track, element);
	markRecordingVideo();
}

/** redraw whenever the source produces a frame; background tabs throttle timers */
function watchRecordingVideo(track: MediaStreamTrack, video: HTMLVideoElement): void {
	const step = () => {
		const entry = recordingVideos.get(track);
		if (entry == null || entry.element !== video) return;
		drawRecordingFrame();
		schedule();
	};
	const schedule = () => {
		if (typeof video.requestVideoFrameCallback === 'function') {
			video.requestVideoFrameCallback(step);
		} else {
			window.setTimeout(step, 33);
		}
	};
	schedule();
}

/** capture the compositing canvas from the start so a share that appears mid-recording lands in the same file */
function createRecordingCanvas(): MediaStream | null {
	try {
		const canvas = window.document.createElement('canvas');
		// 녹화용 화질: 720p/15fps. 공유 화면의 문자는 읽을 수 있고 용량은 크게 줄어든다.
		canvas.width = 1280;
		canvas.height = 720;
		const stream = canvas.captureStream(15);
		recordingCanvas = canvas;
		drawRecordingFrame();
		// 화면이 없는 동안에도 프레임을 계속 내보내야 recorder가 조각을 낸다
		recordingCanvasTimer = window.setInterval(drawRecordingFrame, 1000);
		return stream;
	} catch (err) {
		// without a canvas we cannot add video later; this stays an audio-only recording
		console.warn('[recording] could not capture the canvas; recording audio only', err);
		recordingCanvas = null;
		return null;
	}
}

/** note that the call now has video; the whole recording is converted as video at the end */
function markRecordingVideo(): void {
	const session = recordingSession;
	if (session == null || session.stopping || session.hasVideo || recordingCanvasStream == null) return;
	session.hasVideo = true;
	drawRecordingFrame();
}

function removeRecordingVideo(track: MediaStreamTrack): void {
	const entry = recordingVideos.get(track);
	if (entry == null) return;
	entry.element.pause();
	entry.element.srcObject = null;
	recordingVideos.delete(track);
	drawRecordingFrame();
}

function drawRecordingFrame(): void {
	const canvas = recordingCanvas;
	const ctx = canvas?.getContext('2d');
	if (canvas == null || ctx == null) return;
	ctx.fillStyle = '#111';
	ctx.fillRect(0, 0, canvas.width, canvas.height);

	const ready = [...recordingVideos.values()].filter(v => v.element.readyState >= 2);
	if (ready.length === 0) return;

	const drawFit = (video: HTMLVideoElement, x: number, y: number, w: number, h: number) => {
		const vw = video.videoWidth || 16;
		const vh = video.videoHeight || 9;
		const scale = Math.min(w / vw, h / vh);
		const dw = vw * scale;
		const dh = vh * scale;
		ctx.drawImage(video, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
	};

	// a shared screen gets the whole frame; otherwise lay the cameras out in a grid
	const screen = ready.find(v => v.screen);
	if (screen != null) {
		drawFit(screen.element, 0, 0, canvas.width, canvas.height);
		return;
	}
	const cols = ready.length <= 1 ? 1 : ready.length <= 4 ? 2 : 3;
	const rows = Math.ceil(ready.length / cols);
	const cw = canvas.width / cols;
	const ch = canvas.height / rows;
	ready.forEach((entry, i) => drawFit(entry.element, (i % cols) * cw, Math.floor(i / cols) * ch, cw, ch));
}

function addRecordingTrack(track: MediaStreamTrack, kind: 'mic' | 'others'): void {
	if (recordingSession?.stopping !== false || recordingContext == null) return;
	// the microphone passes through a gain bus so muting stays in sync; other voices feed the mix directly
	const dest = kind === 'mic' ? recordingMicBus : recordingMixedDest;
	if (dest == null || recordingSources.has(track)) return;
	try {
		const source = recordingContext.createMediaStreamSource(new MediaStream([track]));
		source.connect(dest);
		recordingSources.set(track, { source, kind });
	} catch (err) {
		console.warn('[recording] could not connect a track', err);
	}
}

function removeRecordingTrack(track: MediaStreamTrack): void {
	const entry = recordingSources.get(track);
	if (entry == null) return;
	entry.source.disconnect();
	recordingSources.delete(track);
}

function recordingStamp(date: Date): string {
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

// ドライブのファイル名規則 (200 文字以内、\ / .. は使えない) に合わせ、絵文字のshortcodeと零幅文字も落とす。
// 末尾の -NNN と拡張子を入れても 200 に収まるよう、名前の部分は 175 文字までに切る
const RECORDING_NAME_MAX = 175;

function sanitizeRecordingName(name: string): string {
	let cleaned = name
		.replace(/:[\w+-]+(?:@[\w.-]+)?:/g, ' ')
		.replace(/[\u200b-\u200d\u2060\ufeff]/g, '')
		.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, ' ')
		.replace(/\.\./g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	if (cleaned.length > RECORDING_NAME_MAX) {
		cleaned = cleaned.slice(0, RECORDING_NAME_MAX);
		// 代理pairの途中で切らない
		const last = cleaned.charCodeAt(cleaned.length - 1);
		if (last >= 0xd800 && last <= 0xdbff) cleaned = cleaned.slice(0, -1);
		cleaned = cleaned.trim();
	}
	return cleaned;
}

/** ルーム名で録画ファイルを名付ける。ルーム名がなく相手が一人だけなら相手の名前を使う */
async function recordingFileLabel(room: Room, roomId: string): Promise<string> {
	const roomName = sanitizeRecordingName(state.room?.name ?? '');
	if (roomName) return roomName;
	const fallback = 'voice';
	if (room.remoteParticipants.size !== 1) return fallback;
	const otherIdentity = [...room.remoteParticipants.keys()][0];
	try {
		const states = await misskeyApi('chat/rooms/voice/states', { roomIds: [roomId] });
		const voiceState = Array.isArray(states) ? states.find(candidate => candidate.roomId === roomId) : null;
		const other = voiceState?.participants.find(participant => participant.identity === otherIdentity);
		if (other != null) return sanitizeRecordingName(userNameForLabel(other.user)) || fallback;
	} catch {
		// 参加者一覧が取れなければルーム名で保存する
	}
	return fallback;
}

/** 계정에 기억된 녹화 폴더를 가져온다. 없으면 서버가 지금 언어 이름으로 만들고 기억한다. 실패하면 루트에 저장 */
async function ensureRecordingFolder(): Promise<{ id: string; name: string } | null> {
	const name = i18n.ts._voiceCall.recordingFolderName;
	try {
		const folder = await misskeyApi('chat/rooms/voice/recording-folder', { name });
		if (folder?.id != null) return { id: folder.id, name: folder.name };
		return null;
	} catch (err) {
		console.warn('[recording] could not prepare the recordings folder; saving to the drive root', err);
		return null;
	}
}

/** 녹화 원본을 드라이브에 올린다. 변환은 따로 처리하며, 이미 올라간 원본은 다시 올리지 않는다. */
async function uploadRecordingOriginal(session: RecordingSession, blob: Blob, name: string): Promise<{ fileId: string; url: string | null }> {
	const form = new FormData();
	// 서버는 파일보다 먼저 온 인증 토큰만 인정하므로 'i'를 가장 앞에 둔다.
	if ($i != null) form.append('i', $i.token);
	form.append('file', new File([blob], `${name}${session.ext}`, { type: blob.type }));
	// 변환 후 정리할 원본이 기존 첨부와 공유되지 않도록 독립 파일로 저장한다.
	form.append('force', 'true');
	if (session.folderId != null) form.append('folderId', session.folderId);
	let res: Response;
	try {
		res = await window.fetch(apiUrl + '/drive/files/create', { method: 'POST', body: form, credentials: 'omit' });
	} catch {
		throw new RecordingUploadError('network');
	}
	if (!res.ok) {
		const body = await res.json().catch(() => null) as { error?: { id?: string } } | null;
		const id = body?.error?.id;
		const reason = id === 'd08dbc37-a6a9-463a-8c47-96c32ab5f064' ? 'noFreeSpace'
			: res.status === 413 || id === 'b9d8c348-33f0-4673-b9a9-5d4da058977a' ? 'tooLarge' : null;
		throw new RecordingUploadError(reason);
	}
	const file = await res.json() as Misskey.entities.DriveFile;
	return { fileId: file.id, url: file.url ?? null };
}

/** 드라이브에 못 올린 조각을 녹화 전용 임시 보관에 올린다. 변환가 이 조각을 이어 붙여 최종 파일 하나를 만든다. */
async function uploadRecordingTempPart(session: RecordingSession, blob: Blob, name: string): Promise<string> {
	const form = new FormData();
	// 서버는 파일보다 먼저 온 인증 토큰만 인정하므로 'i'를 가장 앞에 둔다.
	if ($i != null) form.append('i', $i.token);
	form.append('file', new File([blob], `${name}${session.ext}`, { type: blob.type }));
	form.append('roomId', session.roomId);
	let res: Response;
	try {
		res = await window.fetch(apiUrl + '/chat/rooms/voice/recording-part', { method: 'POST', body: form, credentials: 'omit' });
	} catch {
		throw new RecordingUploadError('network');
	}
	if (!res.ok) {
		const body = await res.json().catch(() => null) as { error?: { id?: string } } | null;
		const reason = body?.error?.id === '6f4860e9-3726-4f2c-9bef-4d812f810018' ? 'tooLarge' : null;
		throw new RecordingUploadError(reason);
	}
	const part = await res.json() as { id: string };
	return part.id;
}

/** 못 올린 조각들을 임시 보관으로 올린다. 올린 조각은 목록에서 빼고, 못 올린 조각이 남으면 실패로 알린다. */
async function uploadPendingToRecordingStorage(session: RecordingSession, pending: { blob: Blob; name: string; index: number }[]): Promise<void> {
	let firstError: RecordingUploadError | null = null;
	const left: typeof pending = [];
	for (const part of pending) {
		try {
			const partId = await uploadRecordingTempPart(session, part.blob, part.name);
			session.tempParts.push({ partId, name: part.name, index: part.index });
		} catch (err) {
			if (firstError == null) firstError = err instanceof RecordingUploadError ? err : new RecordingUploadError('network');
			left.push(part);
		}
	}
	pending.length = 0;
	pending.push(...left);
	if (firstError != null) throw firstError;
}

/** 올라간 임시 조각들을 순서대로 이어 붙여 최종 파일 하나로 변환한다. 서버가 성공 뒤에 조각을 지운다. */
async function convertRecording(session: RecordingSession): Promise<Misskey.entities.DriveFile> {
	// 드라이브 조각과 임시 보관 조각을 녹화 순서대로 섞어 넘긴다. 서버가 이어 붙여 파일 하나를 만든다.
	const fileIds = [
		...session.parts.map(part => ({ id: part.fileId, index: part.index })),
		...session.tempParts.map(part => ({ id: part.partId, index: part.index })),
	].sort((a, b) => a.index - b.index).map(part => part.id);
	// the server converts one recording per user at a time, so serialize conversions
	const conversion = recordingConversions.then(async () => {
		let result: Misskey.Endpoints['chat/rooms/voice/convert-recording']['res'];
		try {
			result = await misskeyApi('chat/rooms/voice/convert-recording', { fileIds, requestId: session.requestId, video: session.hasVideo, folderId: session.folderId });
		} catch (error) {
			if (isApiError(error) && error.code === 'NO_SUCH_FOLDER') {
				// 폴더가 사라졌으면 다시 확보(재생성)하고, 그래도 없으면 루트로 한 번만 재시도
				const folder = await ensureRecordingFolder();
				session.folderId = folder?.id ?? null;
				session.folderName = folder?.name ?? null;
				result = await misskeyApi('chat/rooms/voice/convert-recording', { fileIds, requestId: session.requestId, video: session.hasVideo, folderId: session.folderId });
			} else {
				throw error;
			}
		}
		return result;
	});
	recordingConversions = conversion.then(() => {}, () => {});
	try {
		const result = await conversion;
		// 최종 파일이 만들어지지 않았으면 저장 성공으로 처리하지 않는다.
		if (result == null) throw new RecordingUploadError(null);
		if (result.download != null) {
			// 드라이브 한도 초과: 최종 파일은 서버가 잠시 보관한다. 기기 저장은 이 한 파일을 받는다.
			session.pendingDownload = result.download;
			throw new RecordingUploadError(result.download.reason);
		}
		const converted = result.file;
		if (converted == null) throw new RecordingUploadError(null);
		// 저장 안내는 실제 저장 위치를 기준으로 한다
		session.pendingDownload = null;
		session.folderId = converted.folderId ?? null;
		session.folderName = converted.folderId != null ? session.folderName : null;
		return converted;
	} catch (error) {
		if (error instanceof RecordingUploadError) throw error;
		const code = isApiError(error) ? error.code : null;
		// 서버 응답 없이 끝난 실패는 서버가 이미 보관을 끝냈을 수 있어 원본 위치를 단정하지 않는다
		const reason = code === 'OUTPUT_TOO_LARGE' || code === 'INPUT_TOO_LARGE' ? 'tooLarge' : code === 'NO_FREE_SPACE' ? 'noFreeSpace' : !isApiError(error) ? 'network' : null;
		throw new RecordingUploadError(reason);
	}
}

/** 응답 유실 뒤에도 실제 남은 결과를 찾는다. 변환을 다시 실행하지 않는 조회 경로. */
async function fetchRecordingResult(session: RecordingSession): Promise<Misskey.Endpoints['chat/rooms/voice/recording-result']['res']> {
	return await misskeyApi('chat/rooms/voice/recording-result', { requestId: session.requestId });
}

/** 조각을 올리는 대로 임시 원본으로 모아 둔다. 변환은 녹화가 끝난 뒤 한 번만 한다 */
function trackRecordingUpload(session: RecordingSession, blob: Blob, name: string, index: number): void {
	if (blob.size === 0) return;
	session.uploads.push((async () => {
		try {
			const { fileId, url } = await uploadRecordingOriginal(session, blob, name);
			session.parts.push({ fileId, url, name, index });
			return true;
		} catch (err) {
			console.error(err);
			session.failedUploads.push({ blob, name, index, reason: err instanceof RecordingUploadError ? err.reason : null });
			return false;
		}
	})());
}

/** 재시도: 폴더를 다시 확인하고, 못 올린 조각을 올린 뒤 모든 조각을 이어 붙여 변환한다 */
async function retryRecording(session: RecordingSession, recording: FailedRecording): Promise<void> {
	const folder = await ensureRecordingFolder();
	session.folderId = folder?.id ?? null;
	session.folderName = folder?.name ?? null;
	const stillPending: FailedRecording['pending'] = [];
	for (const part of recording.pending) {
		try {
			const { fileId, url } = await uploadRecordingOriginal(session, part.blob, part.name);
			recording.uploaded.push({ fileId, url, name: part.name, index: part.index });
		} catch {
			stillPending.push(part);
		}
	}
	recording.pending = stillPending;
	// 드라이브에 여전히 못 올리는 조각은 녹화 전용 임시 보관으로 받아 최종 파일 하나를 만든다.
	await uploadPendingToRecordingStorage(session, recording.pending);
	session.parts = recording.uploaded;
	await convertRecording(session);
}

function createRecordingPart(session: RecordingSession, stream: MediaStream, mime: string | undefined, video: boolean): void {
	const options: MediaRecorderOptions = { ...(mime != null ? { mimeType: mime } : {}), audioBitsPerSecond: 256_000 };
	// 녹화용 영상 비트레이트. 라이브 시청용 12Mbps 대신 2.5Mbps로 용량을 줄인다.
	if (video) options.videoBitsPerSecond = 2_500_000;
	if ($i == null) throw new Error('Recording requires an authenticated user');
	const recorder = createRecordingSegments(stream, options, recordingSegmentBytes($i.policies.maxFileSizeMb, instance.maxFileSize), {
		onSegment: (blob, index) => trackRecordingUpload(session, blob, index === 1 ? session.name : `${session.name}-${String(index).padStart(3, '0')}`, index),
		onStop: () => {
			recordingPart = null;
			teardownRecording();
		},
		onError: error => {
			console.error(error);
			stopRecording();
			os.toast(i18n.ts._voiceCall.recordingStopped);
		},
	});
	recordingPart = { stop: recorder.stop };
}

function stopRecordingVideo(): void {
	for (const track of [...recordingVideos.keys()]) removeRecordingVideo(track);
	recordingCanvas = null;
	if (recordingCanvasTimer != null) window.clearInterval(recordingCanvasTimer);
	recordingCanvasTimer = null;
	recordingCanvasStream?.getTracks().forEach(track => track.stop());
	recordingCanvasStream = null;
}

function teardownRecording(): void {
	stopRecordingVideo();
	const session = recordingSession;
	recordingSession = null;
	if (session != null) void finishRecordingSession(session);
	recordingMicBus = null;
	recordingMixedDest = null;
	recordingRawMicStream?.getTracks().forEach(track => track.stop());
	recordingRawMicStream = null;
	recordingContext?.close().catch(() => {});
	recordingContext = null;
	recordingSources.clear();
}

/** 녹화의 모든 조각을 올린 뒤 이어 붙여 변환한다. 저장됐다고 알리는 것은 정말로 최종 파일 하나가 저장됐을 때뿐 */
async function finishRecordingSession(session: RecordingSession): Promise<void> {
	if (session.uploads.length === 0 && session.parts.length === 0 && session.failedUploads.length === 0) return;
	await Promise.all(session.uploads);
	if (session.failedUploads.length > 0) {
		// 드라이브에 못 올린 조각은 녹화 전용 임시 보관으로 받아, 이미 올라간 조각과 함께 이어 붙여 최종 파일 하나를 만든다.
		const pending = session.failedUploads.map(({ blob, name, index }) => ({ blob, name, index }));
		try {
			await uploadPendingToRecordingStorage(session, pending);
			await convertRecording(session);
		} catch (err) {
			console.error(err);
			session.failed.push({
				reason: err instanceof RecordingUploadError ? err.reason : session.failedUploads[0].reason,
				uploaded: [...session.parts],
				pending,
				ext: session.ext,
			});
		}
	} else if (session.parts.length > 0) {
		try {
			await convertRecording(session);
		} catch (err) {
			console.error(err);
			session.failed.push({ reason: err instanceof RecordingUploadError ? err.reason : null, uploaded: [...session.parts], pending: [], ext: session.ext });
		}
	}
	if (session.failed.length === 0) {
		toastRecordingSaved(session);
		return;
	}
	await offerFailedRecordings(session);
}

function toastRecordingSaved(session: RecordingSession): void {
	os.toast(session.folderName != null
		? i18n.tsx._voiceCall.recordingSavedToFolder({ folder: session.folderName })
		: i18n.ts._voiceCall.recordingSaved);
}

/** 기기 저장: 서버가 만든 최종 파일 한 개만 받는다. 아직 없으면 변환을 시도하고, 끝내 없으면 실패로 알린다. 여러 원본 조각을 내려주지 않는다. */
async function downloadRecording(recording: FailedRecording, session: RecordingSession): Promise<boolean> {
	const save = (blob: Blob, filename: string) => {
		const objectUrl = URL.createObjectURL(blob);
		const a = window.document.createElement('a');
		a.href = objectUrl;
		a.download = filename;
		a.click();
		window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
	};
	const saveFromUrl = async (url: string, filename: string): Promise<boolean> => {
		try {
			const res = await window.fetch(url, { credentials: 'omit' });
			if (!res.ok) throw new Error(`download failed: ${res.status}`);
			save(await res.blob(), filename);
			return true;
		} catch (err) {
			console.warn('[recording] could not download the recording', err);
			return false;
		}
	};
	const saveDownload = async (download: RecordingDownloadRef): Promise<boolean> => {
		if ($i == null) return false;
		try {
			const res = await window.fetch(`${url}/recording-download/${download.id}`, { headers: { Authorization: `Bearer ${$i.token}` } });
			if (!res.ok) throw new Error(`download failed: ${res.status}`);
			save(await res.blob(), download.name);
			return true;
		} catch (err) {
			console.warn('[recording] could not download the kept recording', err);
			return false;
		}
	};
	const fail = () => {
		os.toast(i18n.ts._voiceCall.recordingDownloadFailed);
		return false;
	};
	// 응답을 잃었거나 한도 초과인 경우, 실제 남은 최종 파일 한 개를 받는다 (조각이 이미 지워졌을 수 있다)
	const result = await fetchRecordingResult(session).catch(() => null);
	if (result?.file != null) {
		return result.file.url != null && await saveFromUrl(result.file.url, result.file.name) ? true : fail();
	}
	const download = result?.download ?? session.pendingDownload;
	if (download != null) session.pendingDownload = download;
	if (download != null) {
		return await saveDownload(download) ? true : fail();
	}
	// 아직 최종 파일이 없으면 못 올린 조각까지 임시 보관으로 올려 변환을 시도한다.
	try {
		await uploadPendingToRecordingStorage(session, recording.pending);
		session.parts = recording.uploaded;
		const converted = await convertRecording(session);
		return converted.url != null && await saveFromUrl(converted.url, converted.name) ? true : fail();
	} catch (err) {
		console.warn('[recording] could not prepare the final recording file', err);
		// 변환이 드라이브 한도 초과로 끝나면 서버가 보관한 최종 파일 한 개를 받는다.
		if (session.pendingDownload != null) {
			return await saveDownload(session.pendingDownload) ? true : fail();
		}
		return fail();
	}
}

/** 버리기를 확정하면 실제 남은 자료를 지운다: 최종 결과(응답 유실 뒤 드라이브에 남은 파일·임시 보관)와 임시 조각. 삭제에 실패한 원본은 목록에 남도록 돌려준다. */
async function discardUploadedOriginals(failed: FailedRecording[], session: RecordingSession): Promise<FailedRecording[]> {
	let resultDeleted = true;
	// 조회가 실패하면 결과가 없는지 알 수 없으므로 버리기를 실패로 둔다
	const result = await fetchRecordingResult(session).catch(error => {
		console.warn('[recording] could not look up the recording result', error);
		resultDeleted = false;
		return null;
	});
	if (result?.file != null) {
		try {
			await misskeyApi('drive/files/delete', { fileId: result.file.id });
		} catch (error) {
			if (!(isApiError(error) && error.code === 'NO_SUCH_FILE')) {
				console.warn('[recording] could not delete the converted recording', error);
				resultDeleted = false;
			}
		}
	}
	const download = result?.download ?? session.pendingDownload;
	if (download != null) session.pendingDownload = download;
	if (download != null || session.tempParts.length > 0) {
		try {
			await misskeyApi('chat/rooms/voice/recording-discard', {
				...(download != null ? { id: download.id } : {}),
				...(session.tempParts.length > 0 ? { partIds: session.tempParts.map(part => part.partId) } : {}),
			});
		} catch (error) {
			console.warn('[recording] could not discard the kept recording', error);
			resultDeleted = false;
		}
	}
	const undeleted: FailedRecording[] = [];
	await Promise.all(failed.map(async recording => {
		let allDeleted = resultDeleted;
		for (const part of recording.uploaded) {
			try {
				await misskeyApi('drive/files/delete', { fileId: part.fileId });
			} catch (error) {
				// 이미 지워진 파일은 성공으로 취급한다. 그 밖의 실패는 원본을 남겨 다시 버릴 수 있게 한다
				if (isApiError(error) && error.code === 'NO_SUCH_FILE') continue;
				console.warn('[recording] could not delete a discarded original', error);
				allDeleted = false;
			}
		}
		if (!allDeleted) undeleted.push(recording);
	}));
	return undeleted;
}

/** 드라이브에 원본이 남아 있다고 말해도 되는지. 서버가 최종 파일을 보관 중이거나, 변환 응답 없이 끝나 서버 상태를 모르면 말하지 않는다 */
function isOriginalInDrive(failed: FailedRecording[], session: RecordingSession): boolean {
	if (session.pendingDownload != null) return false;
	const unknownConversion = failed.some(recording => recording.reason === 'network' && recording.pending.length === 0 && recording.uploaded.length > 0);
	return !unknownConversion && failed.some(recording => recording.uploaded.length > 0);
}

/** 저장하지 못한 녹화는 이용자가 고를 때까지 남긴다 (다시 올리기·이 기기에 저장·버리기). 실패한 항목은 선택창을 다시 제공한다 */
async function offerFailedRecordings(session: RecordingSession): Promise<void> {
	let failed = session.failed;
	while (failed.length > 0) {
		const reason = (['noFreeSpace', 'tooLarge', 'network'] as const).find(candidate => failed.some(recording => recording.reason === candidate));
		// 서버가 최종 파일을 보관 중이면 원본 조각은 이미 지워졌으므로 드라이브에 원본이 있다고 보지 않는다
		const hasOriginal = isOriginalInDrive(failed, session);
		const hasUploadFailure = failed.some(recording => recording.pending.length > 0);
		const caption = reason === 'noFreeSpace' ? (hasOriginal ? i18n.ts._voiceCall.recordingConversionNoFreeSpace : i18n.ts.cannotUploadBecauseNoFreeSpace)
			: reason === 'tooLarge' ? (hasOriginal ? i18n.ts._voiceCall.recordingConversionTooLarge : i18n.ts.cannotUploadBecauseExceedsFileSizeLimit)
				: reason === 'network' ? i18n.ts.cannotUploadBecauseNetworkError : undefined;
		const text = hasOriginal
			? hasUploadFailure ? i18n.ts._voiceCall.recordingMixedFailure : i18n.tsx._voiceCall.recordingConversionFailed({ n: failed.length })
			: i18n.tsx._voiceCall.recordingSaveFailed({ n: failed.length });
		const { canceled, result } = await os.actions({
			type: 'error',
			text,
			caption,
			actions: [
				{ value: 'retry', text: i18n.ts.retry, primary: true },
				{ value: 'download', text: i18n.ts._voiceCall.recordingSaveToDevice },
				{ value: 'discard', text: i18n.ts._voiceCall.recordingDiscard, danger: true },
			],
		});
		// 閉じただけでは捨てない。選ぶまでもう一度聞く
		if (canceled) continue;
		if (result === 'download') {
			const results = await Promise.all(failed.map(recording => downloadRecording(recording, session)));
			// 다운로드에 실패한 항목은 다시 고를 수 있게 선택창을 유지한다
			failed = failed.filter((_, i) => !results[i]);
			if (failed.length === 0) return;
			continue;
		}
		if (result === 'discard') {
			const confirmed = await os.confirm({ type: 'warning', text: hasOriginal ? i18n.ts._voiceCall.recordingDiscardConfirmUploaded : i18n.ts._voiceCall.recordingDiscardConfirm });
			if (!confirmed.canceled) {
				const undeleted = await discardUploadedOriginals(failed, session);
				if (undeleted.length === 0) return;
				// 삭제에 실패한 원본은 드라이브에 남는다. 오류로 알리고 다시 버릴 수 있게 목록을 유지한다.
				// 알림이 닫힌 뒤에 목록을 다시 띄운다. 바로 띄우면 알림이 목록 뒤에 가려져 보이지 않는다
				failed = undeleted;
				const originalLeft = isOriginalInDrive(undeleted, session);
				await os.alert({ type: 'error', text: originalLeft ? i18n.tsx._voiceCall.recordingDiscardDeleteFailed({ n: undeleted.length }) : i18n.tsx._voiceCall.recordingDiscardFailed({ n: undeleted.length }) });
			}
			continue;
		}
		const retrying = failed;
		failed = [];
		const results = await os.promiseDialog(Promise.all(retrying.map(recording => retryRecording(session, recording).then(() => true, err => {
			console.error(err);
			recording.reason = err instanceof RecordingUploadError ? err.reason : recording.reason;
			failed.push(recording);
			return false;
		}))), null, null);
		if (results.every(ok => ok)) toastRecordingSaved(session);
	}
}

function resetStatusDelivery(): void {
	if (statusDelivery?.timer != null) window.clearTimeout(statusDelivery.timer);
	statusDelivery?.approval?.reject(new Error('Recording approval canceled'));
	statusDelivery = null;
}

// Keep only the newest settings. A failed report must not leave the server stale for the rest of the call.
// 録音中かどうかもいまの値一つだけを実って送り、終わった録音の痕跡は残さない
function reportStatus(room: Room, force = false): void {
	const roomId = state.room?.id;
	if (current !== room || roomId == null || state.status === 'connecting') return;
	const recording = state.recording || recordingStarting != null;
	const sessionId = room.localParticipant.sid;
	const prev = statusDelivery != null && statusDelivery.room === room && statusDelivery.latest.sessionId === sessionId ? statusDelivery : null;
	const status = { roomId, sessionId, micMuted: !state.micEnabled, deafened: state.deafened, recording };
	let delivery: StatusDelivery;
	if (prev == null) {
		resetStatusDelivery();
		delivery = { room, latest: status, pending: status, sending: false, retryDelay: 1000, timer: null, stopped: false, approval: null };
		statusDelivery = delivery;
	} else {
		if (!force && prev.latest.micMuted === status.micMuted && prev.latest.deafened === status.deafened && prev.latest.recording === status.recording) return;
		// 止めたのは失敗した報告の再送だけ。設定が変わったら、新しい設定はもう一度だけ送ってみる
		// (セッションを確かめる一時的な失敗も ACCESS_DENIED になるので、一度の失敗で通話の残りずっと黙らない)
		prev.stopped = false;
		prev.latest = status;
		prev.pending = status;
		delivery = prev;
	}
	void deliverStatus(delivery);
}

async function deliverStatus(delivery: StatusDelivery): Promise<void> {
	if (statusDelivery !== delivery || current !== delivery.room || delivery.sending || delivery.timer != null || delivery.stopped || delivery.pending == null) return;
	const status = delivery.pending;
	delivery.pending = null;
	delivery.sending = true;
	try {
		await misskeyApi('chat/rooms/voice/status', status);
		delivery.retryDelay = 1000;
		// 録音報告が受け付けられたら、開始を待っている側に知らせる
		if (status.recording === true && delivery.approval != null) {
			delivery.approval.resolve();
			delivery.approval = null;
		}
	} catch (err) {
		if (statusDelivery !== delivery || current !== delivery.room) return;
		const code = isApiError(err) ? err.code : null;
		const permanent = code != null && code !== 'RATE_LIMIT_EXCEEDED' && code !== 'INTERNAL_ERROR' && code !== 'REMOTE_HOST_UNREACHABLE';
		if (code === 'RECORDING_NOT_ALLOWED') state.recordingAllowed = false;
		if (permanent && status.recording === true) {
			if (delivery.approval != null) {
				// まだ開始を待っているあいだの拒否は、開始側が後片付けして知らせる
				delivery.approval.reject(err);
				delivery.approval = null;
			} else if (recordingStarting != null || recordingSession != null) {
				// 録画していると伝えるのを断られたら (持ち主が許さなくなった・通話の資格を確かめられないなど)、理由によらず録画を止め、止めたことを伝える
				stopRecording();
				os.toast(i18n.ts._voiceCall.recordingRejected);
			}
		}
		if (permanent) {
			// Unsupported hosts and permanent API errors must not generate a retry loop.
			// 送り直さないのは失敗した設定だけ。送っているあいだに変わった新しい設定は、下でもう一度だけ送ってみる
			if (delivery.pending == null) {
				delivery.stopped = true;
				return;
			}
		} else {
			delivery.pending ??= status;
			const delay = code === 'RATE_LIMIT_EXCEEDED' ? 60_000 : delivery.retryDelay;
			delivery.retryDelay = Math.min(delivery.retryDelay * 2, 30_000);
			delivery.timer = window.setTimeout(() => {
				delivery.timer = null;
				void deliverStatus(delivery);
			}, delay);
		}
	} finally {
		delivery.sending = false;
	}
	if (statusDelivery === delivery) void deliverStatus(delivery);
}

function setLocalSpeaking(room: Room, speaking: boolean): void {
	state.localSpeaking = speaking;
	const identity = room.localParticipant.identity;
	if (state.speakingIdentities.includes(identity) === speaking) return;
	state.speakingIdentities = speaking
		? [...state.speakingIdentities, identity]
		: state.speakingIdentities.filter(id => id !== identity);
}

// livekit-client は入力装置が抜けたり既定の装置が変わったりすると、マイクのトラックを自分で作り直す (restartTrack)。
// 測っていた MediaStreamTrack はそのとき終わっているので、終わったら測るのをやめてサーバーの知らせに戻り、作り直されたら新しいトラックで測り直す
function watchMicrophoneTrack(room: Room, track: LocalAudioTrack): void {
	// 作り直されても LocalAudioTrack は同じものなので、付け替えるのは別のトラックになったときだけ (restarted の中で付け直すと、その emit にまた呼ばれる)
	if (livekit == null || watchedMicrophoneTrack === track) return;
	unwatchMicrophoneTrack?.();
	const events = livekit.TrackEvent;
	const onRestarted = () => {
		if (current !== room) return;
		startLocalMeter(room);
		if (recordingSession != null) void captureRecordingMicrophone(recordingSession, room);
	};
	const onEnded = () => { stopLocalMeter?.(); };
	track.on(events.Restarted, onRestarted);
	track.on(events.Ended, onEnded);
	watchedMicrophoneTrack = track;
	unwatchMicrophoneTrack = () => {
		track.off(events.Restarted, onRestarted);
		track.off(events.Ended, onEnded);
		watchedMicrophoneTrack = null;
		unwatchMicrophoneTrack = null;
	};
}

function startLocalMeter(room: Room): void {
	stopLocalMeter?.();
	if (livekit == null || current !== room || !state.micEnabled) return;
	const track = room.localParticipant.getTrackPublication(livekit.Track.Source.Microphone)?.track;
	if (track == null || track.kind !== livekit.Track.Kind.Audio) return;
	watchMicrophoneTrack(room, track as LocalAudioTrack);
	if (unmeterableTracks.has(track.mediaStreamTrack)) return;
	try {
		const meter = livekit.createAudioAnalyser(track as LocalAudioTrack, { fftSize: 512 });
		const context = meter.analyser.context;
		const samples = new Float32Array(meter.analyser.fftSize);
		let lastLoudAt = -Infinity;
		const timer = window.setInterval(() => {
			if (current !== room || !state.micEnabled || context.state === 'suspended') return;
			meter.analyser.getFloatTimeDomainData(samples);
			const rms = Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);
			if (rms >= 0.02) lastLoudAt = Date.now();
			setLocalSpeaking(room, Date.now() - lastLoudAt < 150);
		}, 50);
		localMeterContext = context;
		stopLocalMeter = () => {
			window.clearInterval(timer);
			void meter.cleanup().catch(() => {});
			setLocalSpeaking(room, false);
			stopLocalMeter = null;
			localMeterContext = null;
		};
	} catch {
		// Audio metering is optional; failure must not stop the microphone.
		unmeterableTracks.add(track.mediaStreamTrack);
	}
}

// 画面共有の映像トラックと、それを映す video 要素 (どちらも identity ごと)。
// 一つの共有画面を、参加者のチップやタイルの小さなプレビューと、見ている画面の両方に同時に映すことがある。
// 自分の共有画面は受け取るものではないので、送っている手元のトラックをそのまま映す
type ScreenShareView = { element: HTMLVideoElement; preview: boolean };
const screenShareTracks = new Map<string, RemoteTrack | LocalTrack>();
const screenShareViews = new Map<string, Set<ScreenShareView>>();

// 小さなプレビュー用に、共有画面とは別に送る低い層 (320×180、数 fps)。
// 誰もプレビューを出していないあいだは、dynacast が送るのを止める。
// Chromium は一番低い層 (encodings[0]) の priority だけを送信の優先度に使うので、ほかの画面共有の層と同じ medium を付ける
const SCREEN_SHARE_PREVIEW_LAYER = { width: 320, height: 180, maxBitrate: 100_000, maxFramerate: 5, priority: 'medium' } as const;

async function loadLiveKit(): Promise<LiveKit> {
	// 通話しない人にライブラリを読ませないよう、参加時に読み込む
	livekit ??= await import('livekit-client');
	return livekit;
}

export function localIdentityOf(userId: string): string {
	return `${url}/users/${userId}`;
}

async function disconnectCurrentRoom(): Promise<void> {
	const room = current;
	stopRecording();
	current = null;
	stopIceRefresh();
	stopRemoteJoinReport();
	if (room != null) {
		await room.disconnect();
		detachAll(room);
	}
}

/** start recording the whole call as one file (every voice, plus the shared screens when present) */
export async function startRecording(): Promise<void> {
	const room = current;
	const roomId = state.room?.id;
	if (room == null || roomId == null || recordingStarting || recordingPart != null || state.status !== 'connected' || !state.recordingAllowed) return;
	const Context = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
	if (Context == null || typeof MediaRecorder === 'undefined') return;

	// 시작 전체에 소유권을 두어, 취소한 대기의 continuation이 다음 통화의 자원을 덮어쓰지 못하게 한다.
	const attempt = {};
	recordingStarting = attempt;
	state.recordingStarting = true;
	const active = () => recordingStarting === attempt && current === room && state.room?.id === roomId && state.status === 'connected' && state.recordingAllowed;
	let approved = false;
	try {
		// 서버가 녹음을 받아들이는지 먼저 보고한다. 수락과 일시 오류 재시도는 상태 보고의 배달 경로가 맡는다
		reportStatus(room, true);
		const delivery = statusDelivery;
		if (delivery == null || delivery.room !== room) return;
		await new Promise<void>((resolve, reject) => { delivery.approval = { resolve, reject }; });
		approved = true;
		if (!active()) {
			if (current === room && recordingStarting == null && recordingSession == null) reportStatus(room, true);
			return;
		}
		const session: RecordingSession = { roomId, requestId: crypto.randomUUID(), uploads: [], failed: [], stopping: false, micRevision: 0, parts: [], tempParts: [], failedUploads: [], hasVideo: false, folderId: null, folderName: null, pendingDownload: null, name: 'voice', ext: '.webm' };
		recordingSession = session;
		// 녹화 중에는 시청 여부와 무관하게 원격 공유를 구독한다. 준비 구간 동안 들어온 공유도 놓치지 않는다.
		resyncAllSubscriptions();

		const context = new Context();
		// resume을 기다리는 동안에도 stopRecording이 이 context를 닫을 수 있다.
		recordingContext = context;
		await context.resume();
		if (!active()) return;

		const mixedDest = context.createMediaStreamDestination();
		mixedDest.channelCount = 2;
		mixedDest.channelCountMode = 'explicit';
		const micBus = context.createGain();
		micBus.connect(mixedDest);
		recordingMixedDest = mixedDest;
		recordingMicBus = micBus;
		recordingSources.clear();

		syncRecordingMicrophone();

		// 저장 폴더와 파일 이름을 미리 준비한다. 폴더가 없으면 루트에 저장한다
		const [folder, label] = await Promise.all([ensureRecordingFolder(), recordingFileLabel(room, roomId)]);
		if (!active()) return;
		session.folderId = folder?.id ?? null;
		session.folderName = folder?.name ?? null;
		const startedAt = new Date();
		session.name = `${label}-${recordingStamp(startedAt)}`;

		// 처음부터 캔버스를 capture해 두면, 녹음 중간에 나타난 화면도 같은 파일에 담긴다
		recordingCanvasStream = createRecordingCanvas();
		// 준비 구간 동안 이미 들어온 공유는 캔버스가 생긴 지금 영상으로 확정한다.
		if (recordingCanvasStream != null && recordingVideos.size > 0) markRecordingVideo();

		await captureRecordingMicrophone(session, room);
		if (!active()) return;
		const lk = livekit;
		if (lk != null) {
			// my own tab audio is not played to my speakers, so it only reaches the recording here
			const shareAudio = room.localParticipant.getTrackPublication(lk.Track.Source.ScreenShareAudio)?.track;
			if (shareAudio?.mediaStreamTrack != null) addRecordingTrack(shareAudio.mediaStreamTrack, 'others');
			const shareVideo = room.localParticipant.getTrackPublication(lk.Track.Source.ScreenShare)?.track;
			if (shareVideo?.mediaStreamTrack != null) addRecordingVideo(shareVideo.mediaStreamTrack, true);
			for (const participant of room.remoteParticipants.values()) {
				for (const publication of participant.trackPublications.values()) {
					const track = publication.track?.mediaStreamTrack;
					if (track == null) continue;
					if (publication.kind === lk.Track.Kind.Audio) {
						addRecordingTrack(track, 'others');
					} else if (publication.kind === lk.Track.Kind.Video) {
						addRecordingVideo(track, publication.source === lk.Track.Source.ScreenShare);
					}
				}
			}
			for (const track of screenShareTracks.values()) {
				if (track.mediaStreamTrack != null) addRecordingVideo(track.mediaStreamTrack, true);
			}
		}

		// 하나의 recorder가 섞인 음성과 (캔버스가 있으면) 화면을 함께 녹음한다. 화면이 없으면 검은 화면이고, 서버가 음성만 뽑아 mp3로 만든다
		const video = recordingCanvasStream != null;
		const stream = new MediaStream([
			...mixedDest.stream.getAudioTracks(),
			...(recordingCanvasStream?.getVideoTracks() ?? []),
		]);
		const mime = video ? recordingVideoMimeType() : recordingMimeType();
		session.ext = mime != null && (mime.startsWith('video/mp4') || mime.startsWith('audio/mp4')) ? '.mp4' : '.webm';
		createRecordingPart(session, stream, mime, video);

		state.recording = true;
		state.recordingStartedAt = startedAt.getTime();
		reportStatus(room, true);
	} catch (err) {
		if (recordingStarting === attempt) {
			if (isApiError(err) && err.code === 'RECORDING_NOT_ALLOWED') state.recordingAllowed = false;
			stopRecording();
			os.toast(i18n.ts._voiceCall.recordingStartRejected);
		}
	} finally {
		if (recordingStarting === attempt) {
			if (!state.recording) stopRecording();
			recordingStarting = null;
			state.recordingStarting = false;
		}
		// 승인 뒤 실패하거나 취소됐으면 서버에 남은 녹화 표시도 되돌린다.
		if (approved && !state.recording && current === room && recordingStarting == null && recordingSession == null) reportStatus(room, true);
	}
}

/** stop recording and upload what is left */
export function stopRecording(): void {
	const session = recordingSession;
	const hadRecording = recordingStarting != null || session?.stopping === false || state.recording;
	recordingStarting = null;
	state.recordingStarting = false;
	// 시작 승인을 기다리는 중이었으면 더 기다리지 않게 한다. 취소는 거절 토스트 없이 끝난다
	if (statusDelivery?.approval != null) {
		statusDelivery.approval.reject(new Error('Recording approval canceled'));
		statusDelivery.approval = null;
	}
	if (session != null) {
		session.stopping = true;
	}
	// 녹화가 끝나면 공유 구독을 시청·미리보기 기준으로 되돌린다
	resyncAllSubscriptions();
	state.recording = false;
	state.recordingStartedAt = null;
	if (hadRecording && current != null) reportStatus(current, true);
	try {
		recordingPart?.stop();
	} finally {
		// 종료 요청 뒤 원본 마이크 점유는 바로 해제한다. 녹음 destination과 복제 트랙은 최종 이벤트까지 별도로 유지한다.
		recordingRawMicStream?.getTracks().forEach(track => track.stop());
		recordingRawMicStream = null;
	}
	if (recordingPart == null) teardownRecording();
}

function clearRecordingMicrophone(): void {
	for (const [track, source] of recordingSources) if (source.kind === 'mic') removeRecordingTrack(track);
	recordingRawMicStream?.getTracks().forEach(track => track.stop());
	recordingRawMicStream = null;
}

async function captureRecordingMicrophone(session: RecordingSession, room: Room): Promise<void> {
	const active = () => recordingSession === session && !session.stopping && current === room;
	if (!active()) return;
	const revision = ++session.micRevision;
	clearRecordingMicrophone();
	try {
		const raw = await navigator.mediaDevices.getUserMedia({
			audio: { deviceId: prefer.s['voiceCall.inputDeviceId'] ?? undefined, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
		});
		if (!active() || session.micRevision !== revision) {
			raw.getTracks().forEach(track => track.stop());
			return;
		}
		// 장치를 얻는 동안 LiveKit이 발행한 대체 입력도 제거해 같은 마이크를 두 번 섞지 않는다.
		clearRecordingMicrophone();
		recordingRawMicStream = raw;
		syncRecordingMicrophone();
		const track = raw.getAudioTracks()[0];
		if (track != null) addRecordingTrack(track, 'mic');
	} catch {
		if (!active() || session.micRevision !== revision || livekit == null) return;
		const mic = room.localParticipant.getTrackPublication(livekit.Track.Source.Microphone)?.track;
		if (mic?.mediaStreamTrack != null) addRecordingTrack(mic.mediaStreamTrack, 'mic');
	}
}

function syncRecordingMicrophone(): void {
	const enabled = state.micEnabled && !state.deafened;
	for (const track of recordingRawMicStream?.getAudioTracks() ?? []) track.enabled = enabled;
	if (recordingMicBus != null) recordingMicBus.gain.value = enabled ? 1 : 0;
}

/** follow the room owner's recording setting while in the call; recording stops when it is turned off */
export function setRecordingAllowed(roomId: string, allowed: boolean): void {
	if (state.room?.id !== roomId) return;
	state.recordingAllowed = allowed;
	if (!allowed) stopRecording();
}

export async function joinVoiceCall(room: Misskey.entities.ChatRoom, options: { micEnabled?: boolean } = {}): Promise<void> {
	migrateParticipantVolumes();
	// 前の通話の切断を待つあいだに別の参加が始まったら、この参加は捨てる。
	// leaveVoiceCall は joinAttempt を進めるので、ここでは切断だけを行う
	const attempt = ++joinAttempt;
	if (current != null) {
		await disconnectCurrentRoom();
		if (attempt !== joinAttempt) return;
	}

	resetState();
	state.status = 'connecting';
	state.room = room;
	state.recordingAllowed = room.allowRecording === true;

	let credentials: Misskey.entities.ChatRoomsVoiceJoinResponse;
	let lk: LiveKit;
	try {
		[credentials, lk] = await Promise.all([
			misskeyApi('chat/rooms/voice/join', { roomId: room.id }),
			loadLiveKit(),
		]);
	} catch (err) {
		if (attempt === joinAttempt) failToConnect(err);
		return;
	}
	if (attempt !== joinAttempt) return;

	state.mediaProvider = credentials.mediaProvider ?? new URL(credentials.url).origin;
	screenShareLimits = credentials.screenShareLimits;
	const lkRoom = new lk.Room({ adaptiveStream: true, dynacast: true });
	current = lkRoom;
	bindRoomEvents(lk, lkRoom);

	// サーバーが ICE サーバーの一覧を渡したら、空でも、LiveKit が渡す ICE サーバーの代わりにそれを使う。
	// このサーバーの TURN なら LiveKit が NAT の内側にあってもつながる。他のサーバーの通話では、サーバーが確かめたものだけが届き
	// (使えるものが無ければ空の一覧)、他のサーバーの LiveKit が渡す確かめていない ICE サーバーは使わない。
	// LiveKit は rtcConfig.iceServers があればそれを、再接続のときも使い続ける
	const iceServers = credentials.iceServers;
	const connectOptions: RoomConnectOptions = iceServers != null
		? { autoSubscribe: false, rtcConfig: { iceServers } }
		: { autoSubscribe: false };

	try {
		await lkRoom.connect(credentials.url, credentials.token, connectOptions);
	} catch {
		if (current === lkRoom) {
			current = null;
			failToConnect();
		}
		return;
	}
	if (current !== lkRoom) return;

	state.status = 'connected';
	startIceRefresh(lkRoom, room.id, credentials);
	startRemoteJoinReport(lkRoom, room);
	syncAudioBlocked();

	for (const participant of lkRoom.remoteParticipants.values()) {
		for (const publication of participant.trackPublications.values()) {
			applySubscription(lk, publication, participant);
		}
	}

	const outputDeviceId = prefer.s['voiceCall.outputDeviceId'];
	// 출력 장치를 고를 수 없는 브라우저(Safari 계열)에서는 전환을 시도하지 않는다. 증폭기의 출력 장치는 전환이 성공했을 때 오는 ActiveDeviceChanged가 맞춘다
	if (outputDeviceId != null && lk.supportsAudioOutputSelection()) {
		lkRoom.switchActiveDevice('audiooutput', outputDeviceId).catch((err: unknown) => {
			console.warn('[voice-call] failed to switch the output device', err);
		});
	}

	// つながるまでのあいだにスピーカーを切っていたら、マイクは入れない (スピーカーを切っているあいだはマイクも切っておく)
	if ((options.micEnabled ?? prefer.s['voiceCall.micEnabled']) && !state.deafened) await enableMicrophone(lkRoom);
	else reportStatus(lkRoom);
}

export async function leaveVoiceCall(): Promise<void> {
	const attempt = ++joinAttempt;
	stopRecording();
	await disconnectCurrentRoom();
	// 切れるのを待つあいだに次の通話に入り始めていたら、その通話の表示を消さない
	if (attempt === joinAttempt) resetState();
}

/** 自分でマイクを切り替える。選んだ入/切は、次に通話に入るときにも使う */
export async function setMicEnabled(enabled: boolean): Promise<void> {
	const room = current;
	if (room == null) return;
	prefer.commit('voiceCall.micEnabled', enabled);
	if (enabled) {
		// スピーカーを切ったままマイクだけを入れると、聞こえないまま話すことになる。マイクが入ったらスピーカーも戻す。
		// マイクを入れられなかったときは、スピーカーは切ったままにする
		await enableMicrophone(room, state.deafened ? deafenRevision : null);
	} else {
		await disableMicrophone(room);
	}
}

/** 音声処理の設定を反映するために、マイクを入れ直す。自分で選んだ入/切は変えない */
export async function restartMicrophone(): Promise<void> {
	const room = current;
	if (room == null || !state.micEnabled) return;
	await disableMicrophone(room);
	if (current === room && !state.deafened) await enableMicrophone(room);
}

/** スピーカーを切るとマイクも切る。スピーカーを戻してもマイクは切ったまま (自分で入れ直す) */
export function setDeafened(deafened: boolean): void {
	deafenRevision++;
	state.deafened = deafened;
	syncRecordingMicrophone();
	if (current == null) return;
	const room = current;
	applyVolumes(room);
	if (deafened && state.micEnabled) {
		// マイクを切り終えてから一度だけ知らせる (disableMicrophone が知らせる)。切る前に知らせると、スピーカーだけ切ってマイクは入ったままの状態が
		// 一瞬伝わり、知らせも二度になる。切れなかったときは、そのままの状態 (マイクは入ったまま) を知らせる
		disableMicrophone(room).catch(() => reportStatus(room));
		return;
	}
	reportStatus(room);
}

function applyVolumes(room: Room): void {
	for (const participant of room.remoteParticipants.values()) {
		applyVolume(participant);
	}
}

export async function resumeAudio(): Promise<void> {
	if (current == null) return;
	const room = current;
	// 증폭해서 재생 중인 소리도 같은 조작으로 다시 시작한다. 브라우저가 사용자 조작 직후에만 재생을 허용하므로 두 작업을 같은 동기 구간에서 시작하고, 한쪽이 실패해도 다른 쪽은 끝까지 진행한다
	await Promise.allSettled([room.startAudio(), boost?.resume()]);
	if (current !== room) return;
	// startAudio가 원래 요소의 muted를 풀 수 있으므로, 정한 상태를 다시 적용한다
	applyVolumes(room);
	syncAudioBlocked();
}

/** 保存してある参加者の音量。スピーカーをオフにしていても、その前の音量を返す */
export function participantVolume(identity: string, audio: ParticipantAudio): number {
	return clampVolume(prefer.s[VOLUME_PREFERENCES[audio]][identity] ?? 1);
}

/**
 * 声と画面共有の音量を分ける前の設定を、画面共有側へ一度だけ引き継ぐ。
 * 移行前にミュート/音量調整した参加者が、画面共有を始めた途端に既定の 1 で
 * 再生されないようにする。明示的に設定済みの画面共有音量は上書きしない。
 */
export function migrateParticipantVolumes(): void {
	if (prefer.s['voiceCall.screenShareVolumesMigrated']) return;

	const voiceVolumes = prefer.s['voiceCall.participantVolumes'];
	const screenShareVolumes = { ...prefer.s['voiceCall.screenShareVolumes'] };
	let changed = false;
	for (const [identity, volume] of Object.entries(voiceVolumes)) {
		if (screenShareVolumes[identity] == null) {
			screenShareVolumes[identity] = volume;
			changed = true;
		}
	}

	if (changed) prefer.commit('voiceCall.screenShareVolumes', screenShareVolumes);
	prefer.commit('voiceCall.screenShareVolumesMigrated', true);
}

export function setParticipantVolume(identity: string, audio: ParticipantAudio, volume: number): void {
	const key = VOLUME_PREFERENCES[audio];
	prefer.commit(key, { ...prefer.s[key], [identity]: clampVolume(volume) });
	const participant = current?.remoteParticipants.get(identity);
	if (participant != null) applyVolume(participant);
}

// メニューのチェック位置に使う。保存済みの選択を優先し、未選択なら通話が実際に使っているデバイスを返す
// computed の中で読まれるので、変更を追える prefer.r から読む (prefer.s はリアクティブではない)
export function activeAudioDeviceId(kind: 'audioinput' | 'audiooutput'): string {
	return prefer.r[kind === 'audioinput' ? 'voiceCall.inputDeviceId' : 'voiceCall.outputDeviceId'].value ?? current?.getActiveDevice(kind) ?? 'default';
}

export async function selectAudioDevice(kind: 'audioinput' | 'audiooutput', deviceId: string): Promise<void> {
	prefer.commit(kind === 'audioinput' ? 'voiceCall.inputDeviceId' : 'voiceCall.outputDeviceId', deviceId);
	const room = current;
	if (room == null) return;
	try {
		await room.switchActiveDevice(kind, deviceId);
	} catch (err) {
		// 장치를 바꾸지 못해도 처리되지 않은 거부로 남기지 않는다. 마이크는 기존의 안내를 띄운다
		console.warn(`[voice-call] failed to switch the ${kind}`, err);
		if (kind === 'audioinput' && current === room) os.toast(i18n.ts._voiceCall.micUnavailable);
		return;
	}
	if (kind === 'audioinput' && current != null) {
		startLocalMeter(current);
		if (current === room && recordingSession != null) await captureRecordingMicrophone(recordingSession, room);
	}
}

/** LiveKit이 출력 장치 선택을 지원하는 브라우저인지 (Safari 계열은 지원하지 않는다) */
export async function canSelectAudioOutput(): Promise<boolean> {
	// LiveKit을 읽지 못하면 스피커 항목만 빼고 메뉴를 연다
	try {
		return (await loadLiveKit()).supportsAudioOutputSelection();
	} catch {
		return false;
	}
}

export function canShareScreen(): boolean {
	return typeof window.navigator.mediaDevices?.getDisplayMedia === 'function';
}

// 共有する画面を選ぶ画面が出れば、人がやめるまでに少なくともこのくらいはかかる。
// それより早く NotAllowedError が返るのは、選ぶ前にブラウザや OS が拒んだとき (権限が無い、ポリシーで止められているなど)
const SCREEN_SHARE_PICKER_MIN_MS = 250;

export async function startScreenShare(): Promise<void> {
	const room = current;
	if (room == null || livekit == null) return;
	if (pendingScreenShare?.room === room) return pendingScreenShare.promise;
	const { preset, contentHint } = screenSharePreset(livekit, prefer.s['voiceCall.screenShareQuality']);
	const startedAt = Date.now();
	try {
		const captureOptions = {
			audio: prefer.s['voiceCall.screenShareAudio'],
			resolution: preset.resolution,
			contentHint,
		};
		const publishOptions = {
			screenShareEncoding: preset.encoding,
			// 層は低いものから並べる。一番低い層はプレビュー用
			screenShareSimulcastLayers: [
				new livekit.VideoPreset(SCREEN_SHARE_PREVIEW_LAYER.width, SCREEN_SHARE_PREVIEW_LAYER.height, SCREEN_SHARE_PREVIEW_LAYER.maxBitrate, SCREEN_SHARE_PREVIEW_LAYER.maxFramerate, SCREEN_SHARE_PREVIEW_LAYER.priority),
				livekit.ScreenSharePresets.h720fps15,
			],
		};
		if (screenShareLimits) {
			const limits = screenShareLimits;
			const resolution = {
				width: Math.min(preset.resolution.width, limits.maxWidth),
				height: Math.min(preset.resolution.height, limits.maxHeight),
				frameRate: Math.min(preset.resolution.frameRate ?? limits.maxFrameRate, limits.maxFrameRate),
			};
			const promise = publishLimitedScreenShare(room, { ...captureOptions, resolution }, {
				videoCodec: 'vp8', simulcast: false, backupCodec: false,
				screenShareEncoding: { maxBitrate: Math.min(preset.encoding.maxBitrate, limits.maxBitrate), maxFramerate: Math.min(preset.encoding.maxFramerate ?? limits.maxFrameRate, limits.maxFrameRate) },
			}, limits);
			pendingScreenShare = { room, promise };
			try { await promise; } finally { if (pendingScreenShare?.promise === promise) pendingScreenShare = null; }
		} else {
			await room.localParticipant.setScreenShareEnabled(true, captureOptions, publishOptions);
		}
		// 待っているあいだに通話を離れていれば何もしない。共有が終わっていれば (ブラウザの「共有を停止」など) 共有中にはしない
		if (current === room) state.screenSharing = room.localParticipant.isScreenShareEnabled;
	} catch (err) {
		if (current === room) state.screenSharing = false;
		if (err instanceof DOMException && err.name === 'NotAllowedError') {
			// 共有する画面の選択をキャンセルしただけなら何も言わない。選ぶ前に拒まれたなら、許可が要ることを知らせる
			if (Date.now() - startedAt >= SCREEN_SHARE_PICKER_MIN_MS) return;
			os.toast(i18n.ts._voiceCall.screenSharePermissionDenied);
			return;
		}
		os.toast(i18n.ts._voiceCall.screenShareFailed);
	}
}

async function publishLimitedScreenShare(room: Room, capture: import('livekit-client').ScreenShareCaptureOptions, publish: import('livekit-client').TrackPublishOptions, limits: NonNullable<typeof screenShareLimits>): Promise<void> {
	if (room.localParticipant.isScreenShareEnabled) return;
	const tracks = await room.localParticipant.createScreenTracks(capture);
	const published: LocalTrack[] = [];
	try {
		const video = tracks.find(track => track.source === livekit?.Track.Source.ScreenShare);
		if (!video) throw new Error('Screen video track missing');
		await video.mediaStreamTrack.applyConstraints({ width: { max: limits.maxWidth }, height: { max: limits.maxHeight }, frameRate: { max: limits.maxFrameRate } });
		const settings = video.mediaStreamTrack.getSettings();
		if (settings.width == null || settings.height == null || settings.frameRate == null || settings.width > limits.maxWidth || settings.height > limits.maxHeight || settings.frameRate > limits.maxFrameRate) throw new Error('Screen capture exceeds relay limits');
		if (current !== room) return;
		for (const track of tracks) {
			await room.localParticipant.publishTrack(track, publish);
			published.push(track);
			if (current !== room) throw new Error('Voice call ended');
		}
	} catch (error) {
		await Promise.allSettled(published.map(track => room.localParticipant.unpublishTrack(track)));
		throw error;
	} finally {
		if (published.length !== tracks.length || current !== room) tracks.forEach(track => track.stop());
	}
}

export async function stopScreenShare(): Promise<void> {
	if (current == null) return;
	const room = current;
	if (pendingScreenShare?.room === room) await pendingScreenShare.promise.catch(() => {});
	await room.localParticipant.setScreenShareEnabled(false);
	state.screenSharing = false;
}

export function watchScreenShare(identity: string): void {
	if (state.watchingIdentities.includes(identity)) return;
	state.watchingIdentities = [...state.watchingIdentities, identity];
	syncScreenShareSubscription(identity);
}

export function unwatchScreenShare(identity: string): void {
	if (!state.watchingIdentities.includes(identity)) return;
	state.watchingIdentities = state.watchingIdentities.filter(x => x !== identity);
	syncScreenShareSubscription(identity);
}

export function toggleScreenShareWatch(identity: string): void {
	if (state.watchingIdentities.includes(identity)) {
		unwatchScreenShare(identity);
	} else {
		watchScreenShare(identity);
	}
}

/**
 * 共有画面を video 要素に映す。返り値の関数で外す。
 * preview を付けた要素 (チップやタイルの小さなプレビュー) があるあいだは、見ていない共有画面も低い層だけ受け取る
 */
export function attachScreenShare(identity: string, element: HTMLVideoElement, options: { preview?: boolean } = {}): () => void {
	const view: ScreenShareView = { element, preview: options.preview === true };
	let views = screenShareViews.get(identity);
	if (views == null) {
		views = new Set();
		screenShareViews.set(identity, views);
	}
	views.add(view);
	screenShareTracks.get(identity)?.attach(element);
	if (view.preview) syncScreenShareSubscription(identity);
	return () => {
		const registered = screenShareViews.get(identity);
		if (registered == null || !registered.delete(view)) return;
		if (registered.size === 0) screenShareViews.delete(identity);
		screenShareTracks.get(identity)?.detach(element);
		if (view.preview) syncScreenShareSubscription(identity);
	};
}

function screenSharePreset(lk: LiveKit, quality: 'sharp' | 'smooth' | 'high'): { preset: VideoPreset; contentHint: 'detail' | 'motion' } {
	switch (quality) {
		case 'smooth': return { preset: lk.ScreenSharePresets.h720fps30, contentHint: 'motion' };
		case 'high': return { preset: lk.ScreenSharePresets.h1080fps30, contentHint: 'motion' };
		default: return { preset: lk.ScreenSharePresets.h1080fps15, contentHint: 'detail' };
	}
}

function screenSharePublicationOf(room: Room, identity: string): RemoteTrackPublication | undefined {
	const participant = room.remoteParticipants.get(identity);
	if (participant == null || livekit == null) return undefined;
	for (const publication of participant.trackPublications.values()) {
		if (publication.source === livekit.Track.Source.ScreenShare) return publication;
	}
	return undefined;
}

function isScreenSharePreviewed(identity: string): boolean {
	for (const view of screenShareViews.get(identity) ?? []) {
		if (view.preview) return true;
	}
	return false;
}

// 送り手が低い層も送っているか。Firefox は画面共有を simulcast しないので層が 1 つしかなく、
// 低い画質を頼んでも元の画質のまま届く
function hasLowerLayer(publication: RemoteTrackPublication): boolean {
	const info = publication.trackInfo;
	const layerCount = Math.max(info?.layers.length ?? 0, ...(info?.codecs ?? []).map(codec => codec.layers.length));
	if (layerCount > 0) return layerCount >= 2;
	return publication.simulcasted === true;
}

// 녹화 중이면 시청·미리보기와 무관하게 원격 공유를 구독한다. 녹화가 끝나면 시청·미리보기 기준으로 되돌린다.
function isRecordingActive(): boolean {
	return recordingSession != null && !recordingSession.stopping;
}

function resyncAllSubscriptions(): void {
	if (current == null || livekit == null) return;
	for (const participant of current.remoteParticipants.values()) {
		for (const publication of participant.trackPublications.values()) {
			applySubscription(livekit, publication, participant);
		}
	}
}

// 見ている共有画面は高い画質で、プレビューだけを出している共有画面は低い層だけを受け取り、どちらでもなければ受け取らない。
// 낮은 층이 없는 공유 화면은 미리보기만을 위해서는 받지 않는다(미리보기는 공유 아이콘 그대로).
// adaptiveStream も効いているので、映している要素が小さければ、ここで決めた上限よりさらに低い層になる
function syncScreenShareSubscription(identity: string): void {
	if (current == null || livekit == null) return;
	const watched = state.watchingIdentities.includes(identity);
	const recording = isRecordingActive();
	const wanted = watched || recording;
	// 시청 시작·종료에 맞춰 공유 소리의 재생 여부도 갱신한다 (녹화 중 구독은 유지)
	const participant = current.remoteParticipants.get(identity);
	if (participant != null) applyVolume(participant);
	for (const publication of current.remoteParticipants.get(identity)?.trackPublications.values() ?? []) {
		if (publication.source === livekit.Track.Source.ScreenShareAudio) publication.setSubscribed(wanted);
	}
	const publication = screenSharePublicationOf(current, identity);
	if (publication == null) return;
	if (!wanted && !(isScreenSharePreviewed(identity) && hasLowerLayer(publication))) {
		if (publication.isDesired) publication.setSubscribed(false);
		return;
	}
	// 画質の指定は受け取る希望を出してからでないと無視される
	if (!publication.isDesired) publication.setSubscribed(true);
	publication.setVideoQuality(wanted ? livekit.VideoQuality.HIGH : livekit.VideoQuality.LOW);
	// 녹화 중에는 시청 요소가 없어도 adaptiveStream이 영상을 멈추지 않도록 강제로 켠다
	if (recording) publication.setEnabled(true);
}

function forgetScreenShare(identity: string): void {
	state.screenShareIdentities = state.screenShareIdentities.filter(x => x !== identity);
	screenShareTracks.delete(identity);
	state.watchingIdentities = state.watchingIdentities.filter(x => x !== identity);
	syncScreenShareSubscription(identity);
}

function captureOptions(): AudioCaptureOptions {
	return {
		deviceId: prefer.s['voiceCall.inputDeviceId'] ?? undefined,
		echoCancellation: prefer.s['voiceCall.echoCancellation'],
		noiseSuppression: prefer.s['voiceCall.noiseSuppression'],
		autoGainControl: prefer.s['voiceCall.autoGainControl'],
	};
}

// undeafenAt: マイクが入ったらスピーカーも戻すとき、そう決めたときの deafenRevision
async function enableMicrophone(room: Room, undeafenAt: number | null = null): Promise<void> {
	try {
		await room.localParticipant.setMicrophoneEnabled(true, captureOptions());
		if (current !== room) return;
		state.micEnabled = true;
		// 待っているあいだにスピーカーを切り替えていなければ、マイクと一緒にスピーカーも戻す
		if (undeafenAt != null && undeafenAt === deafenRevision && state.deafened) {
			state.deafened = false;
			applyVolumes(room);
		}
		// 許可を待つあいだなどにスピーカーが切られていたら、入ったマイクをすぐ切る (スピーカーを切っているあいだはマイクを入れない)
		if (state.deafened) {
			await disableMicrophone(room).catch(() => reportStatus(room));
			return;
		}
		syncRecordingMicrophone();
		startLocalMeter(room);
		reportStatus(room);
	} catch {
		// マイクが無い・許可されない場合でも、聞くだけの参加者として通話に残る
		if (current !== room) return;
		state.micEnabled = false;
		syncRecordingMicrophone();
		stopLocalMeter?.();
		reportStatus(room);
		os.toast(i18n.ts._voiceCall.micUnavailable);
	}
}

async function disableMicrophone(room: Room): Promise<void> {
	await room.localParticipant.setMicrophoneEnabled(false, captureOptions());
	if (current !== room) return;
	state.micEnabled = false;
	syncRecordingMicrophone();
	stopLocalMeter?.();
	unwatchMicrophoneTrack?.();
	reportStatus(room);
}

// 저장하는 음량은 0~2 (200%)다. audio 요소의 volume은 0~1만 받으므로 (범위 밖은 IndexSizeError),
// 1을 넘는 음량(iPhone·iPad는 100%가 아닌 음량)은 applyVolume이 voice-boost의 증폭 경로로 넘긴다
function clampVolume(volume: number): number {
	return Math.min(MAX_VOLUME, Math.max(0, volume));
}

// 100%를 넘은 음량(iPhone·iPad는 100%가 아닌 음량)으로 재생하는 트랙만 증폭 경로로 재생한다 (webAudioMix는 출력 장치 선택을 망가뜨리므로 쓰지 않는다)
let boost: VoiceBoost | null = null;
let boostSinkId = '';
// 증폭 경로로 넘기기 위해, 구독 중인 음성 트랙을 참가자와 종류별로 기억해 둔다
const audioTracks = new Map<string, RemoteTrack>();
const audioTrackKey = (identity: string, source: string) => `${source}:${identity}`;
// 트랙을 붙일 때 만든 audio 요소. 구독 해제 때는 LiveKit이 이미 트랙에서 요소를 뗀 뒤라서 track.detach()로는 찾을 수 없다
const audioElements = new Map<RemoteTrack, HTMLMediaElement>();
// 트랙마다 붙인 volumechange 처리기. LiveKit은 떼어 낸 요소를 다음 트랙에 다시 쓰므로, 트랙이 없어질 때 함께 뗀다
const audioListeners = new Map<RemoteTrack, AbortController>();
// 원래 요소를 muted로 두기로 한 트랙 (iPhone·iPad에서만 쓴다). LiveKit이 muted를 풀면 다시 건다
const mutedTracks = new Set<RemoteTrack>();

// 브라우저 계열은 LiveKit의 판정으로 통화마다 한 번 정하고 증폭기를 정리할 때 비운다 (출력 장치 선택 지원 여부와 같은 기준). 통화 중에만 부르므로 LiveKit은 읽혀 있다
let callPlatform: ReturnType<typeof detectPlatform> | null = null;

function voicePlatform(): ReturnType<typeof detectPlatform> {
	callPlatform ??= detectPlatform(livekit?.getBrowser(), typeof navigator === 'undefined' ? 0 : navigator.maxTouchPoints ?? 0);
	return callPlatform;
}

function ensureBoost(): VoiceBoost {
	if (boost == null) {
		boost = new VoiceBoost({
			onBlockedChange: () => syncAudioBlocked(),
			// 증폭 경로가 소리를 낼 수 있게 되거나 못 내게 되면, 원래 재생 경로를 끄거나 되살린다
			onReadyChange: () => {
				if (current != null) applyVolumes(current);
			},
			// 출력 장치를 고를 수 있는 브라우저(LiveKit 기준)에서만 전용 audio 요소를 거친다
			useElement: livekit?.supportsAudioOutputSelection() ?? false,
			// iPhone·iPad는 Web Audio만 소리를 내면 무음 스위치를 따르는 범주가 되므로, 소리 없는 요소로 미디어 재생 범주를 유지한다
			keepMediaCategory: voicePlatform().appleMobile,
			settleDelayMs: voicePlatform().settleDelayMs,
		});
		if (boostSinkId !== '') void boost.setSinkId(boostSinkId);
	}
	return boost;
}

/**
 * 슬라이더를 만지는 사용자 조작 안에서 불러, 증폭기의 AudioContext를 깨운다. 이벤트 처리기 안에서 동기적으로 불러야 한다.
 * 조작 중에 시작한 재생만 허용하는 WebKit 계열(Safari, iPhone·iPad의 모든 브라우저)에서만 한다.
 * Chromium·Firefox는 페이지에 사용자 활성화가 있으면 조작 밖에서도 시작할 수 있으므로, 기본 상태의 통화에서는 AudioContext를 만들지 않는다.
 */
export function prepareBoostAudio(): void {
	if (current == null || !voicePlatform().needsGestureToStartAudio) return;
	ensureBoost().prepare();
}

function disposeBoost(): void {
	boost?.dispose();
	boost = null;
	boostSinkId = '';
	callPlatform = null;
	audioTracks.clear();
	mutedTracks.clear();
}

// 트랙을 붙일 때 만든 audio 요소를 화면에서 지운다
function removeAudioElements(track: RemoteTrack): void {
	audioListeners.get(track)?.abort();
	audioListeners.delete(track);
	for (const element of track.detach()) element.remove();
	audioElements.get(track)?.remove();
	audioElements.delete(track);
	mutedTracks.delete(track);
}

// 트랙에 붙은 원래 요소의 muted를 정한다
function setOriginalMuted(track: RemoteTrack, muted: boolean): void {
	if (muted) mutedTracks.add(track);
	else mutedTracks.delete(track);
	for (const element of track.attachedElements) {
		if (element.muted !== muted) element.muted = muted;
	}
}

function syncAudioBlocked(): void {
	state.audioBlocked = current != null && (!current.canPlaybackAudio || (boost?.blocked ?? false));
}

function volumeOf(identity: string, audio: ParticipantAudio): number {
	if (state.deafened) return 0;
	return participantVolume(identity, audio);
}

function applyVolume(participant: RemoteParticipant): void {
	const { Track } = livekit!;
	setSourceVolume(participant, Track.Source.Microphone, volumeOf(participant.identity, 'voice'));
	// 녹화 때문에 구독한 공유 소리는 시청할 때만 스피커로 재생한다. 녹화 입력은 별도의 탭이라 음량과 무관하다.
	const watching = state.watchingIdentities.includes(participant.identity);
	setSourceVolume(participant, Track.Source.ScreenShareAudio, watching ? volumeOf(participant.identity, 'screenShare') : 0);
}

// 소리를 audio 요소로 낼지, 증폭 경로(Web Audio)로 낼지 정한다.
// - 100%인 트랙은 어느 브라우저에서나 원래 요소로만 재생한다 (기본 상태의 통화에서 Web Audio를 쓰지 않는다).
// - iPhone·iPad는 요소의 volume을 쓸 수 없으므로, 0 초과 100% 아닌 음량은 요소를 muted로 두고 증폭 경로로 재생한다. 0%는 요소를 muted로만 둔다.
// - 그 밖의 브라우저는 100% 이하는 요소의 volume, 넘으면 증폭 경로다.
// 원래 경로는 증폭 경로가 실제로 소리를 낼 수 있게 된 뒤에 끈다 (그 전에는 지금 음량으로 계속 재생해서 무음 구간이 생기지 않게 한다).
// 증폭 경로를 만들지 못해도 원래 경로를 그대로 둔다.
// 녹음 믹스는 원래 트랙을 받으므로 여기서 정한 음량과 무관하다
function setSourceVolume(participant: RemoteParticipant, source: Track.Source.Microphone | Track.Source.ScreenShareAudio, volume: number): void {
	const track = audioTracks.get(audioTrackKey(participant.identity, source));
	const platform = voicePlatform();
	const apple = platform.appleMobile;
	if (track != null && volume > 0 && (volume > 1 || (apple && volume !== 1))) {
		const amplifier = ensureBoost();
		if (amplifier.set(track, volume) && amplifier.isReady(track)) {
			participant.setVolume(0, source);
			if (apple) setOriginalMuted(track, true);
		} else {
			participant.setVolume(Math.min(1, volume), source);
			if (apple) setOriginalMuted(track, false);
		}
		syncAudioBlocked();
		return;
	}
	// 원래 경로가 돌아온 뒤에 증폭 경로를 푼다 (0%는 바로 푼다)
	if (track != null) {
		const handoverMs = platform.handoverDelayMs;
		if (volume > 0 && handoverMs > 0) boost?.release(track, handoverMs);
		else boost?.release(track);
	}
	participant.setVolume(Math.min(1, volume), source);
	if (track != null && apple) setOriginalMuted(track, volume === 0);
	syncAudioBlocked();
}

function applySubscription(lk: LiveKit, publication: TrackPublication, participant: RemoteParticipant): void {
	const remote = publication as RemoteTrackPublication;
	switch (publication.source) {
		case lk.Track.Source.Microphone:
			remote.setSubscribed(true);
			break;
		case lk.Track.Source.ScreenShareAudio:
			remote.setSubscribed(state.watchingIdentities.includes(participant.identity) || isRecordingActive());
			break;
		case lk.Track.Source.ScreenShare:
			if (!state.screenShareIdentities.includes(participant.identity)) {
				state.screenShareIdentities = [...state.screenShareIdentities, participant.identity];
			}
			syncScreenShareSubscription(participant.identity);
			break;
		default:
			remote.setSubscribed(false);
	}
}

function bindRoomEvents(lk: LiveKit, room: Room): void {
	const { RoomEvent, Track } = lk;
	const isCurrent = () => current === room;

	// 증폭해서 재생 중인 소리는 전용 audio 요소에서 나오므로, LiveKit이 출력 장치를 바꾸면(직접 고른 경우와 장치가 빠져 스스로 바꾼 경우 모두) 그쪽도 맞춘다
	room.on(RoomEvent.ActiveDeviceChanged, (kind: MediaDeviceKind, deviceId: string) => {
		if (!isCurrent() || kind !== 'audiooutput') return;
		boostSinkId = deviceId;
		void boost?.setSinkId(deviceId);
	});

	room.on(RoomEvent.TrackPublished, (publication: RemoteTrackPublication, participant: RemoteParticipant) => {
		if (isCurrent()) applySubscription(lk, publication, participant);
	});

	room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack, publication: RemoteTrackPublication, participant: RemoteParticipant) => {
		if (!isCurrent()) return;
		if (track.kind === Track.Kind.Audio) {
			addRecordingTrack(track.mediaStreamTrack, 'others');
			const element = track.attach();
			window.document.body.appendChild(element);
			audioElements.set(track, element);
			// LiveKit이 muted를 다시 false로 돌리는 곳(startAudio 등)이 있으므로, 바뀌면 정한 상태로 되돌린다
			audioListeners.get(track)?.abort();
			const listeners = new AbortController();
			audioListeners.set(track, listeners);
			element.addEventListener('volumechange', () => {
				if (mutedTracks.has(track) && !element.muted) element.muted = true;
			}, { signal: listeners.signal });
			const key = audioTrackKey(participant.identity, publication.source);
			// 같은 종류의 새 트랙이 오면 이전 트랙의 증폭은 풀어 둔다
			const previous = audioTracks.get(key);
			if (previous != null && previous !== track) boost?.release(previous);
			audioTracks.set(key, track);
			applyVolume(participant);
			return;
		}
		if (track.kind === Track.Kind.Video) addRecordingVideo(track.mediaStreamTrack, publication.source === Track.Source.ScreenShare);
		if (publication.source === Track.Source.ScreenShare) {
			screenShareTracks.set(participant.identity, track);
			for (const view of screenShareViews.get(participant.identity) ?? []) track.attach(view.element);
		}
	});

	room.on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack, publication: RemoteTrackPublication, participant: RemoteParticipant) => {
		if (track.kind === Track.Kind.Audio) {
			removeRecordingTrack(track.mediaStreamTrack);
			boost?.release(track);
			const key = audioTrackKey(participant.identity, publication.source);
			if (audioTracks.get(key) === track) audioTracks.delete(key);
			removeAudioElements(track);
			syncAudioBlocked();
			return;
		}
		if (track.kind === Track.Kind.Video) removeRecordingVideo(track.mediaStreamTrack);
		if (publication.source === Track.Source.ScreenShare) {
			for (const view of screenShareViews.get(participant.identity) ?? []) track.detach(view.element);
			screenShareTracks.delete(participant.identity);
		}
	});

	room.on(RoomEvent.TrackUnpublished, (publication: RemoteTrackPublication, participant: RemoteParticipant) => {
		if (isCurrent() && publication.source === Track.Source.ScreenShare) forgetScreenShare(participant.identity);
	});

	room.on(RoomEvent.ParticipantDisconnected, (participant: RemoteParticipant) => {
		if (isCurrent()) forgetScreenShare(participant.identity);
	});

	// 自分の共有画面も、送っているあいだはチップやタイルのプレビューと見ている画面に映し、何を共有しているか確かめられるようにする。
	// 映すのは映像だけで、共有している音声は手元では鳴らさない (鳴らすと二重に聞こえる)。
	// 接続をやり直すときは、LiveKit が共有中のトラックをいったん外して送り直すので、ここにもう一度来る
	room.on(RoomEvent.LocalTrackPublished, (publication: LocalTrackPublication, participant: LocalParticipant) => {
		const track = publication.track;
		if (!isCurrent()) return;
		if (publication.source === Track.Source.Microphone) {
			startLocalMeter(room);
			if (track != null && recordingRawMicStream == null) {
				for (const [input, source] of recordingSources) if (source.kind === 'mic') removeRecordingTrack(input);
				addRecordingTrack(track.mediaStreamTrack, 'mic');
			}
			return;
		}
		if (publication.source === Track.Source.ScreenShareAudio) {
			// my own tab audio is not played to my speakers, so it only reaches the recording here
			if (track != null) addRecordingTrack(track.mediaStreamTrack, 'others');
			return;
		}
		if (publication.source !== Track.Source.ScreenShare || track == null) return;
		addRecordingVideo(track.mediaStreamTrack, true);
		state.screenSharing = true;
		screenShareTracks.set(participant.identity, track);
		for (const view of screenShareViews.get(participant.identity) ?? []) track.attach(view.element);
	});

	room.on(RoomEvent.LocalTrackUnpublished, (publication: LocalTrackPublication, participant: LocalParticipant) => {
		// ブラウザの「共有を停止」で終わった場合もここに来る
		if (!isCurrent()) return;
		if (publication.source === Track.Source.ScreenShareAudio) {
			const track = publication.track;
			if (track != null) removeRecordingTrack(track.mediaStreamTrack);
			return;
		}
		if (publication.source !== Track.Source.ScreenShare) return;
		const track = publication.track;
		if (track != null) removeRecordingVideo(track.mediaStreamTrack);
		state.screenSharing = false;
		detachLocalScreenShare(participant.identity);
		forgetScreenShare(participant.identity);
	});

	room.on(RoomEvent.TrackMuted, (publication: TrackPublication, participant: Participant) => {
		if (!isCurrent()) return;
		// オーナーによる強制ミュート
		if (participant === room.localParticipant && publication.source === Track.Source.Microphone) {
			state.micEnabled = false;
			syncRecordingMicrophone();
			stopLocalMeter?.();
			reportStatus(room);
		}
	});

	room.on(RoomEvent.ActiveSpeakersChanged, (speakers: Participant[]) => {
		if (!isCurrent()) return;
		const localIdentity = room.localParticipant.identity;
		const others = speakers.filter(speaker => speaker.identity !== localIdentity).map(speaker => speaker.identity);
		// 自分の発話は、マイクの音を手元で測れているあいだはその結果 (サーバーの知らせより速い) で示し、
		// 測れていない (AudioContext が無い、自動再生の制限で止まっていて無音しか返らないなど) ときはサーバーの知らせに従う
		const metered = stopLocalMeter != null && localMeterContext?.state !== 'suspended';
		const localSpeaking = metered ? state.speakingIdentities.includes(localIdentity) : speakers.some(speaker => speaker.identity === localIdentity);
		state.speakingIdentities = localSpeaking ? [...others, localIdentity] : others;
		if (!metered) state.localSpeaking = localSpeaking;
	});

	room.on(RoomEvent.AudioPlaybackStatusChanged, () => {
		if (isCurrent()) syncAudioBlocked();
	});

	room.on(RoomEvent.Reconnecting, () => {
		if (isCurrent()) {
			state.status = 'reconnecting';
			const refresh = iceRefresh;
			if (refresh?.room === room && Date.now() - refresh.lastSuccess >= ICE_REFRESH_STALE_MS) {
				if (refresh.timer != null) window.clearTimeout(refresh.timer);
				refresh.timer = null; void refreshIceServers(refresh);
			}
		}
	});

	room.on(RoomEvent.Reconnected, () => {
		if (isCurrent()) {
			state.status = 'connected';
			// Keep same-session reports serialized, including requests still in flight before reconnecting.
			reportStatus(room, true);
			startLocalMeter(room);
		}
	});

	room.on(RoomEvent.Disconnected, (reason?: DisconnectReason) => {
		// 自分で退出した場合は leaveVoiceCall が先に current を外しているので何もしない
		if (!isCurrent()) return;
		current = null;
		joinAttempt++;
		detachAll(room);
		resetState();
		const message = disconnectMessage(lk, reason);
		if (message != null) os.toast(message);
	});
}

function disconnectMessage(lk: LiveKit, reason: DisconnectReason | undefined): string | null {
	switch (reason) {
		case lk.DisconnectReason.CLIENT_INITIATED: return null;
		case lk.DisconnectReason.DUPLICATE_IDENTITY: return i18n.ts._voiceCall.joinedFromAnotherTab;
		case lk.DisconnectReason.PARTICIPANT_REMOVED: return i18n.ts._voiceCall.removedFromCall;
		case lk.DisconnectReason.ROOM_DELETED: return i18n.ts._voiceCall.callEnded;
		default: return i18n.ts._voiceCall.connectionFailed;
	}
}

// 止めた自分の共有画面を、映している要素から外す (止めたトラックの最後の画のまま残さない)
function detachLocalScreenShare(identity: string): void {
	const track = screenShareTracks.get(identity);
	if (track == null) return;
	for (const view of screenShareViews.get(identity) ?? []) track.detach(view.element);
}

function detachAll(room: Room): void {
	detachLocalScreenShare(room.localParticipant.identity);
	for (const participant of room.remoteParticipants.values()) {
		for (const publication of participant.trackPublications.values()) {
			const track = publication.track;
			if (track == null) continue;
			const elements = track.detach();
			// 音声の要素はここで作ったものなので消す。映像の要素は画面の部品のものなので、外すのは部品に任せる
			if (track.kind === livekit?.Track.Kind.Audio) {
				for (const element of elements) element.remove();
				// 이 방의 증폭만 푼다. 정리가 늦게 끝나도 지금 통화의 증폭기는 건드리지 않는다
				boost?.release(track);
				removeAudioElements(track as RemoteTrack);
			}
		}
	}
}

export function notifyVoiceCallFailure(err?: unknown): void {
 const code = isApiError(err) ? err.code : undefined;
 const message = code === 'VOICE_RELAY_CAPACITY_EXCEEDED' ? i18n.ts._voiceRelay.full : code === 'VOICE_RELAY_UNREACHABLE' ? i18n.ts._voiceRelay.unreachable : code === 'VOICE_RELAY_REVOKED' ? i18n.ts._voiceRelay.revoked : code === 'REMOTE_HOST_UNSUPPORTED' ? i18n.ts._voiceCall.remoteHostUnsupported : i18n.ts._voiceCall.connectionFailed;
 os.toast(message);
}

function failToConnect(err?: unknown): void { resetState(); notifyVoiceCallFailure(err); }

function resetState(): void {
	stopIceRefresh();
	stopRemoteJoinReport();
	resetStatusDelivery();
	stopRecording();
	state.recording = false;
	state.recordingStartedAt = null;
	state.recordingAllowed = false;
	stopLocalMeter?.();
	unwatchMicrophoneTrack?.();
	disposeBoost();
	// 이전 통화의 요소는 LiveKit이 이미 트랙에서 뗀 뒤라 구독 해제로는 지워지지 않을 수 있으므로 여기서 지운다
	for (const listeners of audioListeners.values()) listeners.abort();
	audioListeners.clear();
	for (const element of audioElements.values()) element.remove();
	audioElements.clear();
	screenShareTracks.clear();
	state.status = 'idle';
	state.room = null;
	state.mediaProvider = null;
	screenShareLimits = undefined;
	state.micEnabled = false;
	syncRecordingMicrophone();
	state.deafened = false;
	state.audioBlocked = false;
	state.speakingIdentities = [];
	state.localSpeaking = false;
	state.screenSharing = false;
	state.screenShareIdentities = [];
	state.watchingIdentities = [];
}
