<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<PageWithHeader ref="pageEl" v-model:tab="tab" centerTitle backFallback="/chat" :backTo="channelId && channelListBack ? channelListPath(roomId!) : undefined" :reversed="split" :tabs="headerTabs" :actions="headerActions">
	<!-- 自分が通話に入っているあいだは、通話 (ステージ) を出す。広いページではステージとチャットを左右に並べ、ステージは一つだけ作ってチャットを置く側の反対へ CSS の順序で移す。
	狭いページではステージをいっぱいに広げ、チャットはその上に下から重ねるシートとして開く -->
	<div v-if="tab === 'chat'" ref="chatTabEl" :style="{ '--voiceCallBottomSpacing': isMobile && isFriendly().value && !mobileFooterInFlow ? 'var(--MI-mobileFooterHeight, 0px)' : '0px' }" :class="[$style.chatTab, { [$style.single]: !split, [$style.split]: split, [$style.narrowCall]: split && voiceInOwnTab, [$style.chatLeft]: split && chatSide === 'left' }]">
		<XStage v-if="split && room" :room="room" :call="voiceCallState" :class="$style.stage" :chatOpen="chatOpen" @toggleChat="chatOpen = !chatOpen"/>
		<div v-if="split && voiceInOwnTab && chatOpen" ref="sheetBackdropEl" :class="$style.sheetBackdrop" @click="chatOpen = false"></div>
		<!-- シートを開いたらすぐ中へフォーカスを移すので、v-show (フォーカスを移す watch より後に表示を切り替える) ではなく style で隠す -->
		<!-- シートはステージの上に重ねるだけなので、ステージ (と暗くした背景) の外、ページのヘッダーや画面下のナビゲーションは使えるままにする (aria-modal にはしない) -->
		<div
			ref="chatPaneEl"
			:class="$style.chatPane"
			:style="!split || chatOpen ? undefined : { display: 'none' }"
			:role="split && voiceInOwnTab && chatOpen ? 'dialog' : undefined"
			:aria-label="i18n.ts._chat.messages"
			@dragover="chatFormEl?.onDragover($event)"
			@drop="chatFormEl?.onDrop($event)"
			@keydown.esc="onSheetEsc"
		>
			<!-- シートを開くと focus trap がステージを inert にするので、通話の状態はシートの中からも読み上げる -->
			<div v-if="split && voiceInOwnTab" :class="$style.sheetHeading">
				<strong>{{ i18n.ts._chat.messages }}</strong>
				<span v-if="chatOpen" class="_srOnly" aria-live="polite">{{ voiceCallStatusText }}</span>
				<button v-tooltip="i18n.ts.close" class="_button" :aria-label="i18n.ts.close" @click="chatOpen = false"><i class="ti ti-x" aria-hidden="true"></i></button>
			</div>
			<button
				v-if="split && !voiceInOwnTab"
				v-tooltip="chatSide === 'right' ? i18n.ts._voiceCall.moveChatLeft : i18n.ts._voiceCall.moveChatRight"
				class="_button" :class="[$style.chatCorner, { [$style.cornerRight]: chatSide === 'left' }]"
				:aria-label="chatSide === 'right' ? i18n.ts._voiceCall.moveChatLeft : i18n.ts._voiceCall.moveChatRight"
				@mousedown="keepChatInputFocus"
				@click="swapChatSide"
			>
				<i :class="chatSide === 'right' ? 'ti ti-layout-sidebar' : 'ti ti-layout-sidebar-right'" aria-hidden="true"></i>
			</button>
			<!-- iOS Safari에서 역방향 스크롤 안의 sticky 입력란이 키보드를 열 때 사라진다.
			입력란은 스크롤 영역 밖에 두고 메시지만 역방향으로 스크롤한다. -->
			<div :class="[$style.chatScroller, { '_pageScrollableReversed': !split }]">
				<!-- 通話の参加バナーはメッセージをスクロールしてもページヘッダーの下に貼り付ける -->
				<MkStickyContainer ref="chatStickyEl" class="_spacer" style="--MI_SPACER-w: 700px;">
					<template #header>
						<XBanner v-if="room && !split" :call="voiceCallState" :class="$style.joinBanner"/>
					</template>
					<div class="_gaps">
						<div v-if="initializing">
							<MkLoading/>
						</div>

						<MkResult v-else-if="fetchError != null" :type="fetchError"/>

						<!-- 다른 서버의 그룹에 막 참여했으면 소유 서버의 기록을 가져오는 동안 기다린다 -->
						<div v-else-if="messages.length === 0 && historyImportStatus === 'running'">
							<MkLoading/>
						</div>

						<div v-else-if="messages.length === 0">
							<div class="_gaps" style="text-align: center;">
								<div>{{ i18n.ts._chat.noMessagesYet }}</div>
								<div v-if="historyImportStatus === 'unavailable'" :class="$style.historyEnd">{{ i18n.ts._chat.cannotFetchMoreHistory }}</div>
								<template v-if="user">
									<div v-if="user.chatScope === 'followers'">{{ i18n.ts._chat.thisUserAllowsChatOnlyFromFollowers }}</div>
									<div v-else-if="user.chatScope === 'following'">{{ i18n.ts._chat.thisUserAllowsChatOnlyFromFollowing }}</div>
									<div v-else-if="user.chatScope === 'mutual'">{{ i18n.ts._chat.thisUserAllowsChatOnlyFromMutualFollowing }}</div>
									<div v-else-if="user.chatScope === 'none'">{{ i18n.ts._chat.thisUserNotAllowedChatAnyone }}</div>
								</template>
								<!-- 招待できるのは主だけなので、ほかの人には招待を勧めない -->
								<template v-else-if="room && !room.isArchived && room.ownerId === $i.id && $i.policies.chatAvailability === 'available'">
									<div aria-live="polite" class="_gaps">
										<div v-if="joinedMemberCount > 0">{{ i18n.tsx._chat.roomMembersJoined({ n: joinedMemberCount }) }}</div>
										<div v-if="sentInvitationCount > 0">{{ i18n.tsx._chat.roomInvitationsWaiting({ n: sentInvitationCount }) }}</div>
										<div v-if="joinedMemberCount === 0 && sentInvitationCount === 0">{{ i18n.ts._chat.inviteUserToChat }}</div>
									</div>
									<div :class="$style.emptyActions">
										<MkButton v-if="joinedMemberCount > 0 || sentInvitationCount > 0" rounded @click="tab = 'members'"><i class="ti ti-users"></i> {{ i18n.ts._chat.viewMembers }}</MkButton>
										<MkButton primary rounded @click="inviteUser"><i class="ti ti-plus"></i> {{ i18n.ts._chat.inviteUser }}</MkButton>
									</div>
								</template>
							</div>
						</div>

						<div v-else ref="timelineEl" class="_gaps" :class="$style.ownScroller">
							<div v-if="canFetchMore" :class="$style.moreRow">
								<MkButton :class="$style.more" :wait="moreFetching" primary rounded @click="fetchMore">{{ i18n.ts.loadMore }}</MkButton>
							</div>
							<!-- 손에 있는 옛 글을 다 보였을 때, 소유 서버의 기록을 아직 가져오는 중인지 더 가져올 수 없는지 -->
							<MkLoading v-else-if="historyImportStatus === 'running'" :em="true"/>
							<div v-else-if="historyImportStatus === 'unavailable'" :class="$style.historyEnd">{{ i18n.ts._chat.cannotFetchMoreHistory }}</div>

							<!-- 過去のメッセージを追加するときは、読んでいる位置を move アニメーションで動かさない。 -->
							<TransitionGroup
								ref="timelineItemsEl"
								:enterActiveClass="prefer.s.animation ? $style.transition_x_enterActive : ''"
								:leaveActiveClass="prefer.s.animation ? $style.transition_x_leaveActive : ''"
								:enterFromClass="prefer.s.animation ? $style.transition_x_enterFrom : ''"
								:leaveToClass="prefer.s.animation ? $style.transition_x_leaveTo : ''"
								:moveClass="prefer.s.animation && !moreFetching ? $style.transition_x_move : ''"
								tag="div" class="_gaps"
							>
								<template v-for="(item, i) in displayTimeline" :key="item.id">
									<!-- TransitionGroup は直下の子コンポーネントを毎回描き直させるので、吹き出しは要素で包む。
									こうすると新着が来ても、まとまりの位置 (真偽値) が変わった吹き出しだけが描き直される -->
									<div v-if="item.type === 'item'" :class="{ [$style.stackedMessage]: groupPositions[i]?.first === false }">
										<XMessage
											:message="item.data"
											:channels="channels"
											:canEdit="true"
											:roomArchived="room?.isArchived === true"
											:firstInGroup="groupPositions[i]?.first ?? true"
											:lastInGroup="groupPositions[i]?.last ?? true"
											:canReply="room?.isArchived !== true && !membershipEnded"
											:canJumpToReply="!membershipEnded"
											@edit="onEditMessage"
											@reply="onReplyMessage"
											@jumpToReply="jumpToMessage"
										/>
									</div>
									<div v-else-if="item.type === 'date'" :class="$style.dateDivider">
										<span><i class="ti ti-chevron-up"></i> {{ item.nextText }}</span>
										<span style="height: 1em; width: 1px; background: var(--MI_THEME-divider);"></span>
										<span>{{ item.prevText }} <i class="ti ti-chevron-down"></i></span>
									</div>
								</template>
							</TransitionGroup>
						</div>

						<div v-if="user && !user.canChat">
							<MkInfo warn>{{ i18n.ts._chat.chatNotAvailableInOtherAccount }}</MkInfo>
						</div>

						<MkInfo v-if="room?.isArchived" warn>{{ i18n.ts._chat.thisRoomIsArchived }}</MkInfo>

						<MkInfo v-if="$i.policies.chatAvailability !== 'available'" warn>{{ $i.policies.chatAvailability === 'readonly' ? i18n.ts._chat.chatIsReadOnlyForThisAccountOrServer : i18n.ts._chat.chatNotAvailableForThisAccountOrServer }}</MkInfo>
					</div>
				</MkStickyContainer>
			</div>
			<div :class="[$style.paneFooter, { [$style.isFriendly]: !split && isMobile && isFriendly().value && !mobileFooterInFlow }]">
				<div ref="formEl" class="_gaps" :class="$style.formArea" @compositionstart="composing = true" @compositionend="composing = false" @focusout="composing = false">
					<Transition name="fade">
						<div v-show="showIndicator" :class="$style.new">
							<button class="_buttonPrimary" :class="$style.newButton" @click="onIndicatorClick">
								<i class="ti ti-circle-arrow-down" :class="$style.newIcon" aria-hidden="true"></i>{{ i18n.ts._chat.newMessage }}
							</button>
						</div>
					</Transition>
					<XForm v-if="initialized && !room?.isArchived && !membershipEnded" ref="chatFormEl" :key="channelId ?? roomId ?? userId" :channelId="channelId" :channels="channels" :user="user" :room="room" :editingMessage="editingMessage" :replyingTo="replyingTo" :class="$style.form" @edited="onEdited" @cancelEdit="onCancelEdit" @cancelReply="onCancelReply" @sent="onSent"/>
				</div>
			</div>
		</div>
	</div>

	<div v-if="tab === 'search'" class="_spacer" style="--MI_SPACER-w: 700px;">
		<XSearch :key="roomId ?? userId" :userId="userId" :roomId="roomId" :channels="channels"/>
	</div>

	<div v-else-if="tab === 'members'" class="_spacer" style="--MI_SPACER-w: 700px;">
		<XMembers v-if="room != null" :key="membershipVersion" :room="room" @inviteUser="inviteUser"/>
	</div>

	<div v-else-if="tab === 'info'" class="_spacer" style="--MI_SPACER-w: 700px;">
		<XInfo v-if="room != null" :room="room" :channels="channels" :sections="sections" @updated="onRoomInfoUpdated" @channelsUpdated="emit('channelsUpdated')" @deleting="deletingOwnRoom = $event"/>
	</div>

</PageWithHeader>
</template>

<script lang="ts" setup>
import { ref, useTemplateRef, computed, watch, nextTick, onMounted, onBeforeUnmount, onDeactivated, onActivated, onUnmounted } from 'vue';
import * as Misskey from 'cherrypick-js';
import { getScrollContainer } from '@@/js/scroll.js';
import { channelConversationPath, channelListPath } from './chat-channel-references.js';
import { useReplyWindowLifecycle } from './use-reply-window-lifecycle.js';
import XReplyOriginalDialog from './XReplyOriginalDialog.vue';
import XMessage from './XMessage.vue';
import XForm from './room.form.vue';
import XSearch from './room.search.vue';
import XMembers from './room.members.vue';
import XInfo from './room.info.vue';
import XBanner from './room.voice.banner.vue';
import XStage from './room.voice.stage.vue';
import { chatJoinErrors, chatLeaveErrors } from './chat-errors.js';
import { acceptReplyEdit, deletedReplyOf, editedReplyOf, loadReplyOriginalWindow } from './chat-reply.js';
import { getUninvitableUsers, inviteUsersToRoom } from './chat-invite.js';
import type { MenuItem } from '@/types/menu.js';
import type { PageHeaderItem } from '@/types/page-header.js';
import * as os from '@/os.js';
import { globalEvents } from '@/events.js';
import { useStream } from '@/stream.js';
import { chatUnreadEventsActive, chatUnreadSubscriptionGap, beginChatUnreadRecheck, restoreChatUnreadGapIfUnchanged } from '@/chat-unread-subscription.js';
import * as sound from '@/utility/sound.js';
import { i18n } from '@/i18n.js';
import { mfmPlain } from '@/utility/mfm-plain.js';
import { ensureSignin } from '@/i.js';
import { misskeyApi } from '@/utility/misskey-api.js';
import { definePage } from '@/page.js';
import { prefer } from '@/preferences.js';
import { refreshCurrentAccount } from '@/accounts.js';
import MkButton from '@/components/MkButton.vue';
import { useRouter } from '@/router.js';
import MkInfo from '@/components/MkInfo.vue';
import { makeDateSeparatedTimelineComputedRef } from '@/utility/timeline-date-separate.js';
import { getChatMessageGroupPositions } from '@/utility/chat-message-grouping.js';
import { acct as getAcct } from '@@/js/user.js';
import { isFriendly } from '@/utility/is-friendly.js';
import { deviceKind } from '@/utility/device-kind.js';
import { useChatRoomVoiceCall } from '@/composables/use-chat-room-voice-call.js';
import { useChatReadingPlace } from '@/composables/use-chat-reading-place.js';
import { useElementWidth } from '@/composables/use-element-width.js';
import { useSoftwareKeyboard } from '@/composables/use-software-keyboard.js';
import { focusTrap } from '@/utility/focus-trap.js';
import { isTouchUsing } from '@/utility/touch.js';
import { voiceCallStatusText } from '@/utility/voice-call-status.js';

const MOBILE_THRESHOLD = 500;
// ページ自身の幅がこれ以上あれば、通話とチャットを左右に並べる
const STAGE_MIN_PAGE_WIDTH = 960;

const isMobile = ref(deviceKind === 'smartphone' || window.innerWidth <= MOBILE_THRESHOLD);
const handleResize = () => {
	isMobile.value = deviceKind === 'smartphone' || window.innerWidth <= MOBILE_THRESHOLD;
};

window.addEventListener('resize', handleResize);

// キーボードが出ているあいだはホームインジケーターの領域も覆われるので、チャット画面では下のセーフエリアの余白を無くす。
// この変数を書くのはこのページだけなので、ほかの画面の余白は変わらない
const pageEl = useTemplateRef('pageEl');
// 포커스가 이 페이지 안의 입력란에 있을 때만 키보드로 센다. 스택의 뒤에 남은 대화가 전경 화면의 입력란을 자기 것으로 세지 않는다.
const keyboardVisible = useSoftwareKeyboard({ scope: () => pageEl.value?.$el ?? null });

const $i = ensureSignin();
const router = useRouter();

const props = defineProps<{
	userId?: string;
	roomId?: string;
	channelId?: string;
	channels?: Misskey.entities.ChatRoomChannel[];
	sections?: Misskey.entities.ChatRoomChannelSection[];
	channelListBack?: boolean;
	mobileFooterInFlow?: boolean;
}>();

// 스택 라우터에서는 뒤에 남은 대화가 전경 화면의 하단 안전 영역까지 바꾸지 않도록, 이 대화가 맨 앞일 때만 여백 변수를 소유한다.
// 라우트가 이 대화인지로 맨 앞을 판단한다 (포커스 포함 관계는 감지기의 scope가 이미 본다).
const isFrontmostConversation = computed(() => {
	const current = router.currentRef.value;
	if (props.userId != null) return current.route.path === '/chat/user/:userId' && current.props.get('userId') === props.userId;
	if (props.roomId != null) {
		// 채널 대화는 채널 경로로 열린다. 채널 화면에서도 이 대화가 맨 앞이면 여백 변수를 소유한다.
		if (props.channelId != null) {
			return current.route.path === '/chat/room/:roomId/channels/:channelId?'
				&& current.props.get('roomId') === props.roomId
				&& current.props.get('channelId') === props.channelId;
		}
		return current.route.path === '/chat/room/:roomId' && current.props.get('roomId') === props.roomId;
	}
	return false;
});

// 정리할 때는 이 인스턴스가 소유한 값만 해제한다. 뒤에 남은 다른 인스턴스의 값까지 지우지 않는다.
let ownsFooterSafeArea = false;
watch([keyboardVisible, isMobile, isFrontmostConversation], ([keyboard, mobile, frontmost]) => {
	if (keyboard && mobile && frontmost) {
		window.document.body.style.setProperty('--MI-mobileFooterSafeAreaBottom', '0px');
		ownsFooterSafeArea = true;
	} else if (ownsFooterSafeArea) {
		window.document.body.style.removeProperty('--MI-mobileFooterSafeAreaBottom');
		ownsFooterSafeArea = false;
	}
}, { immediate: true });
const emit = defineEmits<{ (ev: 'channelsUpdated'): void }>();

export type NormalizedChatMessage = Omit<Misskey.entities.ChatMessageLite, 'fromUser' | 'reactions'> & {
	// 그룹 메시지의 작성자 계정이 없어졌으면 null이고 archivedAuthor로 표시한다
	fromUser: Misskey.entities.UserLite | null;
	editedAt?: string | null;
	deletedAt?: string | null;
	reactions: (Misskey.entities.ChatMessageLite['reactions'][number] & {
		user: Misskey.entities.UserLite;
	})[];
};

const initializing = ref(false);
const initialized = ref(false);
const fetchError = ref<'notFound' | 'error' | null>(null);
const moreFetching = ref(false);
const messages = ref<NormalizedChatMessage[]>([]);
const editingMessage = ref<NormalizedChatMessage | null>(null);

function onEditMessage(message: NormalizedChatMessage) {
	editingMessage.value = message;
	replyingTo.value = null;
}

// 지금 입력창에서 답장하려는 메시지. 대화나 채널이 바뀌면 내린다
const replyingTo = ref<NormalizedChatMessage | null>(null);

function onReplyMessage(message: NormalizedChatMessage) {
	replyingTo.value = message;
	editingMessage.value = null;
}

// 인용을 눌러 원문으로 간다. 불러온 범위의 글은 타임라인에서 바로 스크롤하고,
// 아직 불러오지 않은 옛 글은 목록에 합치지 않고 같은 대화의 조회 결과를 따로 열어 보인다
let jumping = false;

function scrollToMessage(id: string): boolean {
	const el = timelineEl.value?.querySelector<HTMLElement>(`[data-chat-message-id="${CSS.escape(id)}"]`);
	const target = messages.value.find(m => m.id === id);
	if (el == null || target == null || target.deletedAt != null) return false;
	el.scrollIntoView({ block: 'center', behavior: prefer.s.animation ? 'smooth' : 'auto' });
	el.classList.add('chatMessageHighlight');
	window.setTimeout(() => el.classList.remove('chatMessageHighlight'), 1600);
	return true;
}

let originalDispose: (() => void) | null = null;
// 창 안 링크로 이동하면 이 대화가 비활성화되므로, 그때 원문 창이 남지 않게 닫는다
useReplyWindowLifecycle(() => originalDispose?.(), isFrontmostConversation);

async function jumpToMessage(id: string) {
	if (jumping) return;
	jumping = true;
	const version = conversationVersion;
	try {
		if (messages.value.some(m => m.id === id)) {
			if (!scrollToMessage(id)) os.toast(i18n.ts._chat.replyOriginalNotFound);
			return;
		}
		const oldest = olderCursorId ?? messages.value.at(-1)?.id;
		// 불러온 범위 안인데 없는 글은 보이지 않는 글이다
		if (oldest == null || id > oldest) {
			os.toast(i18n.ts._chat.replyOriginalNotFound);
			return;
		}
		const roomId = room.value?.id;
		const userId = user.value?.id;
		let page: Awaited<ReturnType<typeof loadReplyOriginalWindow<Misskey.entities.ChatMessageLite>>>;
		try {
			page = await loadReplyOriginalWindow<Misskey.entities.ChatMessageLite>(query => props.userId
				? misskeyApi('chat/messages/user-timeline', { userId: userId!, includeDeleted: true, ...query })
				: misskeyApi('chat/messages/room-timeline', { roomId: roomId!, ...(props.channelId ? { channelId: props.channelId } : {}), includeDeleted: true, ...query }), id);
		} catch (err) {
			if (destroyed || version !== conversationVersion) return;
			if ((err as Misskey.api.APIError | null)?.code === 'NO_SUCH_CHANNEL') emit('channelsUpdated');
			else os.alert({ type: 'error', text: i18n.ts._chat.actionFailed });
			return;
		}
		if (destroyed || !isActivated || version !== conversationVersion) return;
		const original = page?.find(m => m.id === id);
		if (page == null || original == null || original.deletedAt != null) {
			os.toast(i18n.ts._chat.replyOriginalNotFound);
			return;
		}
		const { dispose } = os.popup(XReplyOriginalDialog, { messages: page.map(normalizeMessage), originalId: id, roomArchived: room.value?.isArchived === true, channels: props.channels }, { closed: () => { if (originalDispose === dispose) originalDispose = null; dispose(); } });
		originalDispose = dispose;
	} finally {
		jumping = false;
	}
}

function onEdited() {
	editingMessage.value = null;
}

function onCancelEdit() {
	editingMessage.value = null;
}

const canFetchMore = ref(false);
// 더 불러오기로 이어 읽을 기준. 페이지로 받은 연속 구간의 가장 오래된 글이며, 실시간으로 끼어든 글과 무관하다
let olderCursorId: string | null = null;
const user = ref<Misskey.entities.UserDetailed | null>(null);
const room = ref<Misskey.entities.ChatRoom | null>(null);
// 다른 서버가 소유한 그룹의 과거 기록 가져오기
const historyImportStatus = computed(() => room.value?.historyImportStatus ?? null);
const joinedMemberCount = ref(0);
const sentInvitationCount = ref(0);
const membershipVersion = ref(0);
const membershipEnded = ref(false);
const deletingOwnRoom = ref(false);
const leavingRoom = ref(false);
let roomDeletedWhileInactive = false;
const connection = ref<Misskey.IChannelConnection<Misskey.Channels['chatUser']> | Misskey.IChannelConnection<Misskey.Channels['chatRoom']> | null>(null);
const showIndicator = ref(false);
const timelineEl = useTemplateRef('timelineEl');
const timelineItemsEl = useTemplateRef('timelineItemsEl');
const timeline = makeDateSeparatedTimelineComputedRef(messages);
// 画面には古い順に並べる
const displayTimeline = computed(() => timeline.value.toReversed());
// 同じ送信者が続けて送ったメッセージは吹き出しをまとめて詰めて表示する
const groupPositions = computed(() => getChatMessageGroupPositions(displayTimeline.value));
const voiceCallState = useChatRoomVoiceCall(room);

const SCROLL_HEAD_THRESHOLD = 200;
// スクロール位置は小数になることがあるので、このくらいの差は最下部とみなす
const SCROLL_BOTTOM_TOLERANCE = 2;

const readingPlace = useChatReadingPlace({
	timeline: timelineEl,
	items: () => Array.from<Element>(timelineItemsEl.value?.$el.children ?? []),
	nearNewest: SCROLL_HEAD_THRESHOLD,
});

// TransitionGroup は描き直す前後で吹き出しの位置を比べ、動いた分をなめらかに動かす。先に場所を戻さないと、戻した分までもう一度動いて見える。
// post の watch は変更の時点で積まれるので、描き直しで積まれる TransitionGroup の updated より先に走る。
// ブラウザのスクロールアンカーは、ここで位置を読んだ時点で済んでいるので、残ったずれだけを直す
watch([displayTimeline, groupPositions], () => {
	readingPlace.keep();
}, { flush: 'post' });

// 追従するのは最新のメッセージが変わったときだけ。編集やリアクション、古いメッセージの読み込みでは動かさない。
// ボタンを押している途中に動かすと、ボタンが逃げて押せなくなる
const newestMessageId = computed(() => messages.value[0]?.id);
let wasNearNewest = true;
let mergingHistory = false;

// 描画のあとに測ると、読んでいた場所を保つためにブラウザが新着の高さの分だけ動かしたあとの位置になり、
// 新着が高いと最下部の近くにいても遠くにいたことになってしまう。column-reverseなのでscrollTopは負になる
watch(newestMessageId, () => {
	const scrollContainer = getScrollContainer(timelineEl.value);
	wasNearNewest = scrollContainer == null || -scrollContainer.scrollTop < SCROLL_HEAD_THRESHOLD;
}, { flush: 'pre' });

// column-reverseなので本来はスクロール位置の最下部への追従は不要なはずだが、おそらくブラウザのバグにより、最下部にスクロールした状態でも追従されない場合がある(スクロール位置が少数になることがあるのが関わっていそう)
// そのため補助として描画のあとに追従を行う
watch(newestMessageId, (_newest, previous) => {
	if (mergingHistory) return;
	// KeepAlive で裏に回っているあいだや、ほかのタブを見ているあいだは、スクロールする箱がない
	const scrollContainer = getScrollContainer(timelineEl.value);
	if (scrollContainer == null) return;

	if (wasNearNewest) {
		scrollContainer.scrollTo({
			top: 0,
			behavior: 'instant',
		});
	} else if (previous != null && hasMessageFromOthersSince(previous)) {
		notifyNewMessage();
	}
}, { flush: 'post' });

// 自分がほかの端末から送ったものは知らせなくていい
function hasMessageFromOthersSince(id: NormalizedChatMessage['id']) {
	for (const message of messages.value) {
		if (message.id === id) return false;
		if (message.fromUserId !== $i.id) return true;
	}
	return false;
}

// この窓から送ったものだけ、読み返している途中でも最新へ移る。チャンネルから届くメッセージでは、自分の別の端末から送ったものと区別できないので、
// 送信の返事で知る。返事とメッセージのどちらが先に届くかは決まっていない
const sentMessageId = ref<NormalizedChatMessage['id'] | null>(null);
const sentMessageArrived = computed(() => sentMessageId.value != null && messages.value.some(m => m.id === sentMessageId.value));

// 앞선 전송이 끝났을 때 새로 고른 답장 대상까지 내리지 않도록, 그 전송이 답하던 글과 같을 때만 내린다
function onCancelReply(replyId?: NormalizedChatMessage['id']) {
	if (replyId == null || replyingTo.value?.id === replyId) replyingTo.value = null;
}

function onSent(id: NormalizedChatMessage['id'], replyId?: NormalizedChatMessage['id']) {
	sentMessageId.value = id;
	if (replyId != null) onCancelReply(replyId);
}

watch(sentMessageArrived, arrived => {
	if (!arrived) return;
	sentMessageId.value = null;
	goToNewest();
}, { flush: 'post' });

function goToNewest() {
	showIndicator.value = false;
	readingPlace.forget();
	getScrollContainer(timelineEl.value)?.scrollTo({
		top: 0,
		behavior: 'instant',
	});
}

router.useListener('same', () => {
	if (tab.value !== 'chat' || split.value) return;
	getScrollContainer(timelineEl.value)?.scrollTo({ top: 0, behavior: 'smooth' });
});

// スクロールする箱は並べ方で変わるので、箱ごとに付け替えずにまとめて受ける (scroll は上へ伝わらないがキャプチャでは受けられる)
function onScrollWhileNotified(ev: Event) {
	if (!showIndicator.value) return;
	const scrollContainer = getScrollContainer(timelineEl.value);
	if (scrollContainer != null && ev.target === scrollContainer && -scrollContainer.scrollTop < SCROLL_BOTTOM_TOLERANCE) {
		showIndicator.value = false;
	}
}

window.addEventListener('scroll', onScrollWhileNotified, { capture: true, passive: true });

// タブを移ったり閉じたりしたら案内も終わる
watch(timelineEl, el => {
	if (el == null) showIndicator.value = false;
});

function normalizeMessage(message: Misskey.entities.ChatMessageLite | Misskey.entities.ChatMessage): NormalizedChatMessage {
	// 일대일의 원문 작성자는 대화 상대와 나뿐이므로 목록에서 바로 정한다
	const reply = message.reply != null && message.reply.fromUser == null && message.reply.fromUserId != null && message.toRoomId == null
		? { ...message.reply, fromUser: message.reply.fromUserId === $i.id ? $i : user.value }
		: message.reply;
	return {
		...message,
		reply,
		// 일대일 메시지에는 작성자가 실리지 않는다. 그룹 메시지의 null은 계정이 없어진 작성자다
		fromUser: message.fromUser !== undefined ? message.fromUser : (message.fromUserId === $i.id ? $i : user.value!),
		reactions: message.reactions.map(record => ({
			...record,
			user: record.user ?? (message.fromUserId === $i.id ? user.value! : $i),
		})),
	};
}

function toFetchError(err: unknown): 'notFound' | 'error' {
	const code = (err as { code?: string } | null)?.code;
	return code === 'NO_SUCH_ROOM' || code === 'NO_SUCH_USER' ? 'notFound' : 'error';
}

let conversationVersion = 0;
let initializingKey = '';
let destroyed = false;

function conversationKey() {
	return `${props.userId ?? ''}:${props.roomId ?? ''}:${props.channelId ?? ''}`;
}

async function openFirstChannel(target: Misskey.entities.ChatRoom) {
	const version = conversationVersion;
	const key = conversationKey();
	const list = await misskeyApi('chat/rooms/channels/list', { roomId: target.id });
	if (destroyed || !isActivated || version !== conversationVersion || key !== conversationKey() || target.id !== props.roomId) return;
	// 스택 라우터에서 뒤에 남은 대화는 채널형 전환 이동을 미룬다. 돌아온 시점의 재초기화가 맨 위 채널을 연다.
	if (prefer.s['experimental.stackingRouterView'] && !isFrontmostConversation.value) return;
	if (list[0]) router.replaceByPath(channelConversationPath(target.id, list[0].id));
}

function onRoomInfoUpdated(updated: Misskey.entities.ChatRoom) {
	if (updated.id !== props.roomId) return;
	room.value = updated;
	if (updated.hasChannels && !props.channelId) void openFirstChannel(updated);
}

async function initialize() {
	const LIMIT = 20;
	const key = conversationKey();
	if (destroyed || !isActivated || (initializing.value && initializingKey === key)) return;
	initializingKey = key;
	const version = ++conversationVersion;
	originalDispose?.();
	const sameTarget = () => !destroyed && version === conversationVersion && key === conversationKey();
	// 스택 라우터에서 뒤에 남은 그룹 대화는 초기화 응답으로 상태를 적용하거나 안내·이동·구독 연결을 하지 않는다. 돌아온 시점에 다시 초기화한다.
	// 1:1 대화는 뒤에서도 받은 응답을 적용하고 구독을 연결한다.
	const current = () => sameTarget() && isActivated && (props.roomId == null || !prefer.s['experimental.stackingRouterView'] || isFrontmostConversation.value);
	connection.value?.dispose();
	connection.value = null;
	initializing.value = true;
	initialized.value = false;
	deletingOwnRoom.value = false;
	leavingRoom.value = false;
	fetchError.value = null;
	// タイムラインの取得自体が既読にするので、その前に空白を覚えておく
	const gapAtRead = chatUnreadSubscriptionGap();
	messages.value = [];
	olderCursorId = null;
	editingMessage.value = null;
	replyingTo.value = null;
	user.value = null;
	room.value = null;
	canFetchMore.value = false;
	moreFetching.value = false;
	latestRoomPeopleRequest++;
	// 일대일과 그룹의 연결은 같은 이름의 쪽지 이벤트를 쓰지만 타입이 달라 연결마다 따로 등록한다
	let userConnection: Misskey.IChannelConnection<Misskey.Channels['chatUser']> | null = null;
	let roomConnection: Misskey.IChannelConnection<Misskey.Channels['chatRoom']> | null = null;
	try {
		if (props.userId) {
			const [u, m] = await Promise.all([
				misskeyApi('users/show', { userId: props.userId }),
				misskeyApi('chat/messages/user-timeline', { userId: props.userId, limit: LIMIT, includeDeleted: true }),
			]);
			if (!current()) return;
			user.value = u;
			messages.value = m.map(normalizeMessage);
			userConnection = useStream().useChannel('chatUser', { otherId: u.id });
			connection.value = userConnection;
		} else if (props.roomId) {
			const r = await misskeyApi('chat/rooms/show', { roomId: props.roomId });
			if (!current()) return;
			if (r.invitationExists) {
				const { canceled } = await os.confirm({ type: 'question', title: mfmPlain(r.name), room: r, text: i18n.ts._chat.youAreNotAMemberOfThisRoomButInvited + '\n' + i18n.ts._chat.doYouAcceptInvitation });
				if (!current()) return;
				if (canceled) { router.push('/chat'); return; }
				try {
					await os.apiWithDialog('chat/rooms/join', { roomId: r.id }, undefined, chatJoinErrors);
					globalEvents.emit('chatRoomInvitationHandled', r.id, 'joined');
				} catch {
					if (current()) router.push('/chat');
					return;
				}
				if (current()) { initializing.value = false; void initialize(); }
				return;
			}
			if (r.hasChannels && !props.channelId) {
				await openFirstChannel(r);
				return;
			}
			const m = await misskeyApi('chat/messages/room-timeline', { roomId: r.id, ...(props.channelId ? { channelId: props.channelId } : {}), limit: LIMIT, includeDeleted: true });
			if (!current()) return;
			room.value = r;
			messages.value = m.map(normalizeMessage);
			olderCursorId = m.at(-1)?.id ?? null;
			void refreshRoomPeople();
			roomConnection = useStream().useChannel('chatRoom', { roomId: r.id, ...(props.channelId ? { channelId: props.channelId } : {}) });
			connection.value = roomConnection;
			connection.value.on('channelsUpdated', () => {
				// 뒤에서도 재초기화는 시작한다. 초기화가 맨 앞 판정으로 이동을 미루고, 돌아온 시점에 이어 받는다.
				if (!sameTarget() || !isActivated) return;
				if (props.channelId) emit('channelsUpdated');
				else void initialize();
			});
			connection.value.on('roomUpdated', onRoomUpdated);
			connection.value.on('membershipStarted', onMembershipChanged);
			connection.value.on('membershipEnded', onMembershipEnded);
			connection.value.on('roomDeleted', onRoomDeleted);
			connection.value.on('historyImported', onHistoryImported);
		}
		if (!current()) return;
		canFetchMore.value = messages.value.length === LIMIT;
		if (userConnection != null) {
			userConnection.on('_subscribed_', readAgain);
			userConnection.on('message', payload => { if (sameTarget()) onMessage(payload); });
			userConnection.on('deleted', payload => { if (sameTarget()) onDeleted(payload); });
			userConnection.on('react', payload => { if (sameTarget()) onReact(payload); });
			userConnection.on('unreact', payload => { if (sameTarget()) onUnreact(payload); });
			userConnection.on('updated', payload => { if (sameTarget()) onUpdated(payload); });
		}
		if (roomConnection != null) {
			roomConnection.on('_subscribed_', readAgain);
			roomConnection.on('message', payload => { if (sameTarget()) onMessage(payload); });
			roomConnection.on('deleted', payload => { if (sameTarget()) onDeleted(payload); });
			roomConnection.on('react', payload => { if (sameTarget()) onReact(payload); });
			roomConnection.on('unreact', payload => { if (sameTarget()) onUnreact(payload); });
			roomConnection.on('updated', payload => { if (sameTarget()) onUpdated(payload); });
		}
		window.document.addEventListener('visibilitychange', onVisibilitychange);
		initialized.value = true;
		membershipEnded.value = false;
		recheckUnreadSign(gapAtRead);
	} catch (err) {
		if (!current()) return;
		const code = (err as Misskey.api.APIError | null)?.code;
		if (props.roomId && code === 'ROOM_DELETED') notifyRoomClosed(i18n.ts._chat.roomDeleted);
		else if (props.roomId && membershipEnded.value) notifyRoomClosed(i18n.ts._chat.removedFromRoom);
		else if (props.roomId && code === 'NO_SUCH_ROOM') notifyRoomClosed(membershipEnded.value ? i18n.ts._chat.removedFromRoom : i18n.ts._chat.roomUnavailable);
		else if (props.channelId && code === 'NO_SUCH_CHANNEL') emit('channelsUpdated');
		else fetchError.value = toFetchError(err);
	} finally {
		// 뒤에서 미룬 초기화도 initializing을 닫아, 돌아온 시점의 재초기화가 같은 키 재진입 가드에 막히지 않게 한다.
		if (sameTarget()) initializing.value = false;
	}
}

watch(() => [props.userId, props.roomId, props.channelId], () => { void initialize(); });

// 既読になった知らせはバージョン付きイベントで届くので、購読が健康なら会話を読んだあとにアカウントを問い合わせない。
// 聞いていないあいだに出た知らせはあとから流れてこない。リアルタイムモードを切っているあいだと、
// ページを開いた直後やつなぎ直した直後の購読の空白がそうで、印が点いたまま残る。そのときだけサーバーへ確かめ直す。
// 空白はこの画面の外 (chat-unread-subscription) で覚えているので、この画面を作る前に起きた空白も確かめ直せる。
// 読み直し自身も購読と競合する。だから確かめ直すかは完了時ではなく読み直しの開始時の空白で決める
function recheckUnreadSign(gapAtRead: boolean) {
	if (!$i.hasUnreadChatMessages) return;
	if (chatUnreadEventsActive() && !gapAtRead) return;
	// 연결 상태에 따라 공백 해소·중복 억제가 달라진다. 단절 중 발행은 공백을 남겨 복구 뒤 첫 열기의 확인 의무를 유지하고,
	// 연결 중 발행은 공백을 해소하되 실패하면 되돌린다.
	const { issue, failToken } = beginChatUnreadRecheck();
	if (!issue) return;
	refreshCurrentAccount({ protectChatUnread: true, rejectOnFailure: true })
		.catch(() => restoreChatUnreadGapIfUnchanged(failToken));
}

// 見ているページかどうか。戻ってきたときに立てるのは、下の onActivated の先頭
let isActivated = true;

onDeactivated(() => {
	isActivated = false;
	if (initializing.value) { conversationVersion++; initializing.value = false; }
	showIndicator.value = false;
});

/** 이전 글을 한 쪽 불러온다. 실패하면 false (오류는 여기서 알린다) */
async function fetchMore(): Promise<boolean> {
	const LIMIT = 30;
	const version = conversationVersion;
	if (moreFetching.value || !messages.value.length) return true;
	moreFetching.value = true;
	try {
		const newMessages = props.userId ? await misskeyApi('chat/messages/user-timeline', {
			userId: user.value!.id, limit: LIMIT, untilId: messages.value[messages.value.length - 1].id, includeDeleted: true,
		}) : await misskeyApi('chat/messages/room-timeline', {
			roomId: room.value!.id, ...(props.channelId ? { channelId: props.channelId } : {}), limit: LIMIT, untilId: olderCursorId ?? messages.value[messages.value.length - 1].id, includeDeleted: true,
		});
		if (destroyed || version !== conversationVersion) return true;
		const earlierLoaded = readingPlace.whileLoadingEarlier();
		if (props.userId) {
			messages.value.push(...newMessages.map(normalizeMessage));
		} else {
			// 기준 뒤에는 실시간으로 먼저 끼어든 옛 글이 있을 수 있다. 받은 페이지와 겹치지 않게 id로 합쳐 정렬한다
			const existing = new Set(messages.value.map(message => message.id));
			const added = newMessages.filter(message => !existing.has(message.id)).map(normalizeMessage);
			const cursorIndex = olderCursorId == null ? -1 : messages.value.findIndex(message => message.id === olderCursorId);
			const live = cursorIndex === -1 ? [] : messages.value.slice(cursorIndex + 1);
			if (live.length === 0) messages.value.push(...added);
			else messages.value = [...messages.value.slice(0, cursorIndex + 1), ...[...live, ...added].toSorted((a, b) => a.id < b.id ? 1 : -1)];
			// 병합 등으로 이미 더 오래된 위치까지 내려간 커서는 늦게 돌아온 응답으로 되돌리지 않는다
			const pageOldest = newMessages.at(-1)?.id;
			if (pageOldest != null && (olderCursorId == null || pageOldest < olderCursorId)) {
				olderCursorId = pageOldest;
			}
		}
		canFetchMore.value = newMessages.length === LIMIT;
		await nextTick();
		earlierLoaded();
		return true;
	} catch (err) {
		if (!destroyed && version === conversationVersion) {
			if ((err as Misskey.api.APIError | null)?.code === 'NO_SUCH_CHANNEL') emit('channelsUpdated');
			else os.alert({ type: 'error', text: i18n.ts._chat.actionFailed });
		}
		return false;
	} finally {
		if (version === conversationVersion) moreFetching.value = false;
	}
}

// 見ていないあいだに届いたメッセージは、見に戻ったときに既読にする。サーバーは会話ごとに既読にするので、最後の一通を伝えれば足りる
let arrivedWhileAway: NormalizedChatMessage['id'] | null = null;

function onMessage(message: Misskey.entities.ChatMessageLite) {
	if (props.roomId && message.toRoomId != null && message.toRoomId !== props.roomId) return;
	if (props.channelId && message.toRoomChannelId !== props.channelId) return;
	// 読み直しのほうが先に届けていることがある
	if (messages.value.some(m => m.id === message.id)) return;

	if (!('shouldNotify' in message) || message.shouldNotify !== false) sound.playMisskeySfx('chatMessage');

	// 読み直しで手元にもっと新しいものが入っていても、順番を崩さない
	const index = messages.value.findIndex(m => m.id < message.id);
	messages.value.splice(index === -1 ? messages.value.length : index, 0, normalizeMessage(message));

	if (message.fromUserId !== $i.id) {
		// TODO: DOM的にバックグラウンドになっていないかどうかも考慮する
		if (!window.document.hidden && isActivated) {
			connection.value?.send('read', {
				id: message.id,
			});
		} else {
			arrivedWhileAway = message.id;
		}
	}
}

function readWhatArrivedWhileAway() {
	if (arrivedWhileAway == null || !isActivated || window.document.hidden) return;

	connection.value?.send('read', {
		id: arrivedWhileAway,
	});
	arrivedWhileAway = null;
	// 이어서 실행하는 catchUp에서 읽기 완료와 계정의 미읽음 상태를 함께 확인한다.
	eventsMayBeMissing = true;
}

function onDeleted(id: string) {
	noteChangeDuringRead();
	// リロード後と同じく、削除済みの吹き出しとして残す
	const message = messages.value.find(m => m.id === id);
	if (message) {
		message.deletedAt = new Date().toISOString();
		message.text = null;
		message.fileId = null;
		message.file = null;
		message.fileIds = [];
		message.files = [];
		message.reactions = [];
		message.emojis = {};
	}
	// 이 글에 답한 글의 인용에는 내용을 남기지 않는다
	for (const m of messages.value) {
		if (m.reply?.id === id) m.reply = deletedReplyOf(m.reply);
	}
	if (editingMessage.value?.id === id) {
		editingMessage.value = null;
	}
	if (replyingTo.value?.id === id) {
		replyingTo.value = null;
	}
}

function onReact(ctx: Parameters<Misskey.Channels['chatUser']['events']['react']>[0] | Parameters<Misskey.Channels['chatRoom']['events']['react']>[0]) {
	noteChangeDuringRead();
	const message = messages.value.find(m => m.id === ctx.messageId);
	if (message) {
		// 1on1の時はuserは省略される
		const reactor = room.value == null ? (message.fromUserId === $i.id ? user.value! : $i) : ctx.user!;
		// 読み直しのほうが先に届けていることがある
		if (message.reactions.some(r => r.reaction === ctx.reaction && r.user.id === reactor.id)) return;
		message.reactions.push({ reaction: ctx.reaction, user: reactor });
	}
}

function onUnreact(ctx: Parameters<Misskey.Channels['chatUser']['events']['unreact']>[0] | Parameters<Misskey.Channels['chatRoom']['events']['unreact']>[0]) {
	noteChangeDuringRead();
	const message = messages.value.find(m => m.id === ctx.messageId);
	if (message) {
		const userId = ctx.user?.id ?? (message.fromUserId === $i.id ? user.value?.id : $i.id);
		const index = message.reactions.findIndex(r => r.reaction === ctx.reaction && r.user.id === userId);
		if (index !== -1) {
			message.reactions.splice(index, 1);
		}
	}
}

// 원문 id별로 인용에 반영한 가장 늦은 수정 시각. 목록 밖 원문의 이벤트가 뒤바뀌어 와도 인용을 되돌리지 않는다.
const replyEditedAt = new Map<string, number>();

function onUpdated(ctx: Parameters<Misskey.Channels['chatRoom']['events']['updated']>[0] & { shouldNotify?: boolean }) {
	noteChangeDuringRead();
	const message = messages.value.find(m => m.id === ctx.messageId);
	if (message && !message.deletedAt) {
		if (message.editedAt && Date.parse(ctx.editedAt) <= Date.parse(message.editedAt)) return;
		if (ctx.shouldNotify === true) sound.playMisskeySfx('chatMessage');
		message.text = ctx.text;
		message.editedAt = ctx.editedAt;
		if (ctx.channelRefs != null) message.channelRefs = ctx.channelRefs;
		if (ctx.emojis != null) message.emojis = ctx.emojis;
	}
	// 이 글에 답한 글의 인용도 고친 본문으로 바꾼다
	// 원문이 목록에 없어도 불러온 답장의 인용은 고친다
	if ((message == null || !message.deletedAt) && acceptReplyEdit(replyEditedAt, ctx.messageId, ctx.editedAt)) {
		for (const m of messages.value) {
			if (m.reply != null) m.reply = editedReplyOf(m.reply, ctx.messageId, ctx.text);
		}
	}
}

function onRoomUpdated(ctx: Parameters<Misskey.Channels['chatRoom']['events']['roomUpdated']>[0]) {
	noteChangeDuringRead();
	if (room.value == null || room.value.id !== ctx.roomId) return;
	room.value = {
		...room.value,
		name: ctx.name,
		description: ctx.description,
		isArchived: ctx.isArchived,
		allowRecording: ctx.allowRecording,
		// 아이콘 필드는 아이콘이나 장식이 바뀐 갱신에만 함께 온다.
		...(ctx.iconUrl !== undefined ? {
			iconId: ctx.iconId,
			iconUrl: ctx.iconUrl,
			iconBlurhash: ctx.iconBlurhash,
			iconDecorations: ctx.iconDecorations,
		} : {}),
	};
}

// 入力欄がなくなるので編集も終わる。解除したときに編集へ戻ると、入力中の内容が原文に戻ってしまう
watch(() => room.value?.isArchived, isArchived => {
	if (isArchived) {
		editingMessage.value = null;
		replyingTo.value = null;
	}
});

function onMembershipChanged() {
	membershipVersion.value++;
	refreshRoomPeople();
}

let latestRoomPeopleRequest = 0;

// まだ誰も話していないルームで、招待したあとどうなっているかを主に見せる。送った招待は主にしか読めない
async function refreshRoomPeople() {
	const target = room.value;
	if (target == null || target.ownerId !== $i.id || messages.value.length > 0) return;

	const request = ++latestRoomPeopleRequest;
	try {
		const [members, invitations] = await Promise.all([
			misskeyApi('chat/rooms/members', { roomId: target.id, limit: 50 }),
			misskeyApi('chat/rooms/invitations/outbox', { roomId: target.id, limit: 50 }),
		]);
		// 遅れて返ってきた古い人数で、新しい人数を置き換えない
		if (request !== latestRoomPeopleRequest || target.id !== room.value?.id || destroyed) return;
		joinedMemberCount.value = members.filter(member => member.userId !== target.ownerId).length;
		sentInvitationCount.value = invitations.length;
	} catch {
		// 次に知らされたときに読み直せるので、今の表示のままにする
	}
}

function onMembershipEnded(ctx: Parameters<Misskey.Channels['chatRoom']['events']['membershipEnded']>[0]) {
	if (ctx.userId !== $i.id) {
		onMembershipChanged();
		return;
	}
	closeRoom();
	// 自分で退出したときは、退出の結果として leaveRoom が移動する
	if (leavingRoom.value) return;
	// 스택 라우터에서 뒤에 남은 대화는 안내·이동을 미룬다. 돌아온 시점의 재초기화가 퇴장을 확인해 안내한다.
	if (isActivated && (!prefer.s['experimental.stackingRouterView'] || isFrontmostConversation.value)) notifyRoomClosed(i18n.ts._chat.removedFromRoom);
}

// 가져온 옛 글은 새 글로 알려지지 않는다. 진행을 알려 오면 옛 글을 다시 읽을 수 있게 한다
function onHistoryImported(ctx: Parameters<Misskey.Channels['chatRoom']['events']['historyImported']>[0]) {
	if (room.value == null) return;
	if (messages.value.length > 0 && ctx.status === 'completed') {
		void refreshImportedHistory();
	} else {
		room.value = { ...room.value, historyImportStatus: ctx.status };
		if (messages.value.length > 0) return;
		readAgain();
	}
}

let refreshingImportedHistory = false;
let importedHistoryRefreshPending = false;

async function refreshImportedHistory() {
	importedHistoryRefreshPending = true;
	if (refreshingImportedHistory) return;
	refreshingImportedHistory = true;
	try {
		while (importedHistoryRefreshPending && room.value != null && messages.value.length > 0) {
			importedHistoryRefreshPending = false;
			const version = conversationVersion;
			const roomId = room.value.id;
			const channelId = props.channelId;
			const oldest = messages.value[messages.value.length - 1].id;
			const imported: Misskey.entities.ChatMessageLiteForRoom[] = [];
			let untilId: string | undefined;
			try {
				for (;;) {
					// untilDate / untilId を付けると、履歴の再取得で既読にならない。未来の日付はサーバーの現在時刻に丸められる。
					const page = await misskeyApi('chat/messages/room-timeline', {
						roomId, ...(channelId ? { channelId } : {}), limit: 100, includeDeleted: true,
						...(untilId ? { untilId } : { untilDate: Number.MAX_SAFE_INTEGER }),
					});
					if (destroyed || version !== conversationVersion) return;
					imported.push(...page);
					const last = page.at(-1)?.id;
					if (page.length < 100 || last == null || last <= oldest || last === untilId) break;
					untilId = last;
				}
			} catch {
				// 取得できなかった範囲は、次の読み直しで再試行できる。
				if (!destroyed && version === conversationVersion && room.value != null) {
					room.value = { ...room.value, historyImportStatus: 'completed' };
					canFetchMore.value = true;
				}
				return;
			}
			const existing = new Set(messages.value.map(message => message.id));
			const added = imported.filter(message => !existing.has(message.id)).map(normalizeMessage);
			const restore = readingPlace.whileMergingHistory();
			mergingHistory = true;
			room.value = { ...room.value!, historyImportStatus: 'completed' };
			canFetchMore.value = true;
			messages.value = [...messages.value, ...added].toSorted((a, b) => a.id < b.id ? 1 : -1);
			// 더 불러오기 기준은 이번에 받은 페이지의 끝으로 옮긴다. 화면 배열 끝은 실시간으로 끼어든 글일 수 있어 연속 구간의 증거가 아니다. 이미 더 오래된 위치까지 받은 커서는 되돌리지 않는다
			const mergedOldest = imported.at(-1)?.id;
			if (mergedOldest != null && (olderCursorId == null || mergedOldest < olderCursorId)) {
				olderCursorId = mergedOldest;
			}
			await nextTick();
			restore();
			mergingHistory = false;
		}
	} finally {
		refreshingImportedHistory = false;
	}
}

function onRoomDeleted() {
	closeRoom();
	// 自分で削除したときは、削除の結果として room.info.vue が移動する
	if (deletingOwnRoom.value) return;
	// 스택 라우터에서 뒤에 남은 대화는 기존 미룸 표식을 세우고, 돌아온 시점에 한 번 안내한다.
	if (isActivated && (!prefer.s['experimental.stackingRouterView'] || isFrontmostConversation.value)) {
		notifyRoomClosed(i18n.ts._chat.roomDeleted);
	} else {
		roomDeletedWhileInactive = true;
	}
}

function notifyRoomClosed(text: string) {
	// 別のページへ移ったあとで分かったときは、戻ってきたときに確かめ直して知らせる
	if (!isActivated) return;
	os.alert({ type: 'info', text });
	// 履歴に残すと、戻るたびにこの案内へ連れ戻されてしまう
	router.replace('/chat');
}

function closeRoom() {
	membershipEnded.value = true;
	initialized.value = false;
	messages.value = [];
	editingMessage.value = null;
	replyingTo.value = null;
	room.value = null;
	canFetchMore.value = false;
	connection.value?.dispose();
	connection.value = null;
}

function onIndicatorClick(ev: MouseEvent) {
	goToNewest();
	// キーボードで押すと、押したボタンが消えてフォーカスの行き先がなくなるので入力欄へ。
	// マウスや指で押したときは、ソフトウェアキーボードを出さないよう動かさない
	if (ev.detail === 0) formEl.value?.querySelector('textarea')?.focus({ preventScroll: true });
}

function notifyNewMessage() {
	showIndicator.value = true;
}

function onVisibilitychange() {
	if (window.document.hidden) return;
	readWhatArrivedWhileAway();
	catchUp();
}

let eventsMayBeMissing = false;
let readingAgain = false;

// チャンネルの購読が済むまでに起きたことは、あとから流れてこない。開いた直後も、ストリームがつながり直したあとも読み直して埋める
function readAgain() {
	eventsMayBeMissing = true;
	catchUp();
}

// 読み直しの結果は、問い合わせた時点のもの。そのあいだに届いた変更を上書きするかもしれないので、もう一度読む
function noteChangeDuringRead() {
	if (readingAgain) eventsMayBeMissing = true;
}

async function catchUp() {
	// タイムラインを取得すると既読になるので、見ていないあいだは見に戻るまで待つ
	if (readingAgain || !eventsMayBeMissing || !initialized.value || !isActivated || window.document.hidden) return;
	// 스택 라우터에서 뒤에 남은 대화의 복구 읽기는 미룬다. 현재 경로로 돌아온 시점에 이어서 읽는다.
	if (prefer.s['experimental.stackingRouterView'] && !isFrontmostConversation.value) return;
	eventsMayBeMissing = false;

	readingAgain = true;
	let finished = false;
	try {
		finished = await readLatest();
	} finally {
		readingAgain = false;
	}
	// 読んでいるあいだに、また読み直す理由ができた
	if (finished) catchUp();
}

/** @returns 一時的な失敗で読めなかったときは false */
async function readLatest(): Promise<boolean> {
	const LIMIT = 20;
	// こちらも取得自体が既読にするので、その前に空白を覚えておく
	const gapAtRead = chatUnreadSubscriptionGap();
	const version = conversationVersion;
	let r: Misskey.entities.ChatRoomsShowResponse | null;
	let m: (Misskey.entities.ChatMessageLite | Misskey.entities.ChatMessage)[];
	try {
		[r, m] = await Promise.all([
			props.roomId ? misskeyApi('chat/rooms/show', { roomId: props.roomId }) : null,
			props.roomId
				? misskeyApi('chat/messages/room-timeline', { roomId: props.roomId, ...(props.channelId ? { channelId: props.channelId } : {}), limit: LIMIT, includeDeleted: true })
				: misskeyApi('chat/messages/user-timeline', { userId: props.userId!, limit: LIMIT, includeDeleted: true }),
		]);
	} catch (err) {
		if (destroyed || version !== conversationVersion) return true;
		if ((err as Misskey.api.APIError | null)?.code === 'NO_SUCH_CHANNEL') { emit('channelsUpdated'); return true; }
		// 一時的な失敗なら、次の機会まで今の表示のままにする
		const code = (err as Misskey.api.APIError | null | undefined)?.code;
		if (code !== 'NO_SUCH_ROOM' && code !== 'ROOM_DELETED') {
			eventsMayBeMissing = true;
			return false;
		}
		if (!initialized.value || leavingRoom.value || deletingOwnRoom.value) return true;
		// 조회 도중 다른 화면으로 바뀌었으면 이 응답으로 닫거나 이동하지 않고, 돌아온 시점으로 미룬다.
		if (prefer.s['experimental.stackingRouterView'] && !isFrontmostConversation.value) {
			eventsMayBeMissing = true;
			return true;
		}
		// 外されたか、削除された。どちらなのかと、また招待されているかどうかは initialize が確かめて案内する
		closeRoom();
		if (isActivated) initialize();
		return true;
	}
	if (!initialized.value || destroyed || version !== conversationVersion) return true;

	const latest = m.map(x => normalizeMessage(x));
	const latestIds = new Set(latest.map(x => x.id));
	// 最新のページが手元のものとつながらないなら、あいだが抜ける。古い方は捨てて読み直してもらう
	const hasGap = latest.length === LIMIT && !messages.value.some(x => x.id === latest[LIMIT - 1].id);
	const kept = messages.value.filter(x => !latestIds.has(x.id) && (!hasGap || x.id > latest[0].id));
	messages.value = [...kept, ...latest].toSorted((a, b) => a.id < b.id ? 1 : -1);
	if (hasGap) {
		canFetchMore.value = true;
		olderCursorId = latest.at(-1)?.id ?? null;
	}
	if (messages.value.find(x => x.id === editingMessage.value?.id)?.deletedAt != null) editingMessage.value = null;
	// 끊긴 사이에 원문이 지워졌으면 답장 대상도 내린다
	if (messages.value.find(x => x.id === replyingTo.value?.id)?.deletedAt != null) replyingTo.value = null;

	if (r != null) {
		room.value = r;
		onMembershipChanged();
	}
	recheckUnreadSign(gapAtRead);
	return true;
}

// 断られた招待のように、ルームのチャンネルには流れない変更もある
let listChannel: Misskey.IChannelConnection<Misskey.Channels['main']> | null = null;

onMounted(() => {
	initialize();
	useStream().on('_connected_', readAgain);
	if (props.roomId) {
		listChannel = useStream().useChannel('main');
		listChannel.on('chatRoomListChanged', refreshRoomPeople);
	}
});

onUnmounted(() => {
	window.removeEventListener('resize', handleResize);
	window.removeEventListener('scroll', onScrollWhileNotified, { capture: true });
});

onActivated(() => {
	// ルーターはページを非同期コンポーネントに包んでキャッシュする。そのとき Vue は onActivated をページが登録したのと逆の順に呼ぶので、
	// 別の onActivated で立てると、戻ってきたときの処理が「まだ見ていない」と判断して何もしない。同じ場所で先に立てる
	isActivated = true;

	if (roomDeletedWhileInactive) {
		roomDeletedWhileInactive = false;
		notifyRoomClosed(i18n.ts._chat.roomDeleted);
		return;
	}
	if (!initialized.value) {
		initialize();
	} else {
		readWhatArrivedWhileAway();
		catchUp();
		// 실패한 보호 확인이 공백을 되돌렸다면, 다시 들어온 이 대화가 확인 의무를 이어받는다.
		// catchUp이 읽기를 시작했다면 그 읽기가 시작 시점의 공백을 보고 확인하므로, 여기서는 겹쳐 발행하지 않는다.
		if (!readingAgain && chatUnreadSubscriptionGap()) recheckUnreadSign(true);
	}
});

// 스택 라우터는 뒤에 남은 대화를 언마운트/비활성화하지 않으므로 onActivated가 오지 않는다.
// 전경으로 돌아온 순간(라우트가 이 대화로 복귀)이 재진입 시점이다. 읽기가 진행 중이면 그 읽기가
// 시작 시점의 공백을 보고 확인하므로 겹쳐 발행하지 않는다. 공백 확인은 KeepAlive 경로의 onActivated와
// 같은 판정을 공유하므로, 먼저 발행한 쪽이 공백을 해소하면 다른 쪽은 건너뛴다.
watch(isFrontmostConversation, (frontmost, wasFrontmost) => {
	if (!frontmost || wasFrontmost) return;
	if (prefer.s['experimental.stackingRouterView']) {
		// 뒤에 있는 동안 미룬 삭제 안내는 돌아온 시점에 한 번 띄운다 (KeepAlive의 onActivated와 같은 처리).
		if (roomDeletedWhileInactive) {
			roomDeletedWhileInactive = false;
			notifyRoomClosed(i18n.ts._chat.roomDeleted);
			return;
		}
		// 스택 라우터는 뒤에 남은 대화를 비활성화하지 않으므로 onActivated가 오지 않는다. 돌아온 시점에 미룬 읽기를 이어 한다.
		catchUp();
		// 닫힌 그룹 대화는 돌아온 시점에 다시 초기화한다. 진행 중인 초기화는 그 응답이 이어 받는다.
		if (props.roomId != null && !initialized.value && !initializing.value) {
			void initialize();
			return;
		}
	}
	if (!initialized.value || readingAgain) return;
	if (chatUnreadSubscriptionGap()) recheckUnreadSign(true);
});

onBeforeUnmount(() => {
	destroyed = true;
	originalDispose?.();
	conversationVersion++;
	latestRoomPeopleRequest++;
	connection.value?.dispose();
	listChannel?.dispose();
	useStream().off('_connected_', readAgain);
	window.document.removeEventListener('visibilitychange', onVisibilitychange);
	if (ownsFooterSafeArea) {
		window.document.body.style.removeProperty('--MI-mobileFooterSafeAreaBottom');
		ownsFooterSafeArea = false;
	}
});

async function inviteUser() {
	const target = room.value;
	if (target == null) return;

	const invitees = await os.selectUsers({ includeSelf: false, localOnly: false, unavailableUsers: getUninvitableUsers(target.id) });
	const sent = await inviteUsersToRoom(target.id, invitees);
	// 送った招待の一覧はメンバータブを開いたときにしか読み込まない
	if (sent > 0) onMembershipChanged();
}

async function leaveRoom() {
	if (room.value == null) return;

	const { canceled } = await os.confirm({
		type: 'warning',
		text: i18n.tsx._chat.leaveRoomConfirm({ name: mfmPlain(room.value.name) }),
		room: room.value,
	});
	if (canceled) return;

	leavingRoom.value = true;
	try {
		await os.apiWithDialog('chat/rooms/leave', {
			roomId: room.value.id,
		}, undefined, chatLeaveErrors);
	} catch {
		// The dialog already explained the failure, and the member is still in the room.
		leavingRoom.value = false;
		return;
	}
	router.push('/chat');
}

function showMenu(ev: PointerEvent) {
	const menuItems: MenuItem[] = [{ text: i18n.ts.search, icon: 'ti ti-search', action: () => { tab.value = 'search'; } }];

	if (room.value) {
		if (room.value.ownerId === $i.id) {
			if (!room.value.isArchived) {
				menuItems.push({
					text: i18n.ts._chat.inviteUser,
					icon: 'ti ti-user-plus',
					action: () => {
						inviteUser();
					},
				});
			}
			// 초대 링크는 정보 탭에서 관리한다. 보관 중에도 링크를 볼 수 있다
			menuItems.push({
				text: i18n.ts._chat._inviteLink.title,
				icon: 'ti ti-link',
				action: () => {
					tab.value = 'info';
				},
			});
			// 削除は情報タブにある。メニューから探す人のために、そこへの道を置く
			menuItems.push({
				text: i18n.ts._chat.roomInfoAndDelete,
				icon: 'ti ti-info-circle',
				action: () => {
					tab.value = 'info';
				},
			});
		} else {
			menuItems.push({
				text: i18n.ts._chat.leave,
				icon: 'ti ti-x',
				action: () => {
					leaveRoom();
				},
			});
		}
	}

	os.popupMenu(menuItems, ev.currentTarget ?? ev.target);
}

const tab = ref('chat');

// ウィンドウではなくページ自身の幅で決める (デッキの列やウィジェットでページの幅は変わる)
const chatTabEl = useTemplateRef('chatTabEl');
const pageWidth = useElementWidth(chatTabEl);
// 通話に入っているときにステージをどう出すか。狭いページではステージだけを出してチャットはシートにし、広いページでは左右に並べる。
// モバイルでは横向きなどで広くても並べない (並べた形は、モバイルの画面下のナビゲーションの分を空けていない)
const voiceInOwnTab = computed(() => isMobile.value || (pageWidth.value != null && pageWidth.value < STAGE_MIN_PAGE_WIDTH));
const wantsSplit = computed(() => voiceCallState.inThisCall.value);
const chatOpen = ref(true);
// 通話に入ったらステージを前に出す (狭いページではチャットを閉じる)。ただしページの幅が分かるまでは決めない。
// 幅が分かる前に「広い」として開いたままにすると、幅が分かった途端にシートが勝手に開いてフォーカスを奪う。
// 通話中にページが狭くなったときも同じく、開いたチャットをそのままシートにせず閉じる (広くなれば横に並べて開く)
const layoutKnown = computed(() => isMobile.value || pageWidth.value != null);
watch([voiceCallState.inThisCall, voiceInOwnTab, layoutKnown], ([joined, ownTab, known]) => {
	if (!known) return;
	chatOpen.value = !joined || !ownTab;
}, { immediate: true });

// 入力欄で変換中 (IME) のあいだも並べ方を変えない。入力欄を移すと変換中の文字が確定されたり消えたりする
const composing = ref(false);

// 変換を終えないまま入力欄が消えたり裏に回ったりすると compositionend が届かないことがあるので、そこで忘れる
watch(tab, () => {
	composing.value = false;
	// メンバータブで招待を取り消したかもしれない
	if (tab.value === 'chat') refreshRoomPeople();
});

onDeactivated(() => {
	composing.value = false;
});

// 実際の並べ方。変換中のあいだは前の並べ方のままにして (入力欄を動かすと変換中の文字が確定されたり消えたりする)、終わったら決め直す
const splitLayout = ref(false);

watch([wantsSplit, composing], () => {
	if (composing.value) return;
	splitLayout.value = wantsSplit.value;
}, { immediate: true, flush: 'sync' });

const split = computed(() => tab.value === 'chat' && splitLayout.value);
const chatPaneEl = useTemplateRef('chatPaneEl');
const sheetBackdropEl = useTemplateRef('sheetBackdropEl');
let sheetTrap: { release: () => void } | null = null;
let sheetReturnFocus: HTMLElement | null = null;
watch(() => split.value && voiceInOwnTab.value && chatOpen.value, open => {
	if (open && chatPaneEl.value) {
		sheetReturnFocus = window.document.activeElement instanceof HTMLElement ? window.document.activeElement : null;
		// inert にするのはこのページの中 (ステージ) だけ。暗くするのもステージの上だけなので、見えているヘッダーやナビゲーションは使える
		const boundary = chatTabEl.value;
		const backdropTrap = sheetBackdropEl.value ? focusTrap(sheetBackdropEl.value, { hasInteractionWithOtherFocusTrappedEls: true, boundary }) : null;
		const paneTrap = focusTrap(chatPaneEl.value, { hasInteractionWithOtherFocusTrappedEls: true, boundary });
		sheetTrap = { release: () => { backdropTrap?.release(); paneTrap.release(); } };
		// キーボードではすぐ書けるよう入力欄へ。触って操作する端末では、開いただけでソフトウェアキーボードが出ないよう閉じるボタンへ
		const textarea = isTouchUsing ? null : chatPaneEl.value.querySelector<HTMLElement>('textarea');
		(textarea ?? chatPaneEl.value.querySelector<HTMLElement>('button'))?.focus();
	} else if (sheetTrap) {
		releaseSheetTrap();
	}
}, { flush: 'post' });

function releaseSheetTrap() {
	sheetTrap?.release();
	sheetTrap = null;
	if (sheetReturnFocus?.isConnected) sheetReturnFocus.focus({ preventScroll: true });
	sheetReturnFocus = null;
}

// 画面を移るときはシートを閉じて解放する (戻ってきたときに開いたままにしない)
router.useListener('change', () => {
	if (sheetTrap == null) return;
	chatOpen.value = false;
	releaseSheetTrap();
});
onBeforeUnmount(() => releaseSheetTrap());
onDeactivated(() => {
	// 戻ってきたときに、focus trap の無いシートが開いたままにならないよう閉じておく
	if (sheetTrap != null) chatOpen.value = false;
	releaseSheetTrap();
});

// 変換中の Esc は変換の取り消しなので、シートは閉じない
function onSheetEsc(ev: KeyboardEvent) {
	if (ev.isComposing || ev.keyCode === 229) return;
	if (split.value && voiceInOwnTab.value) chatOpen.value = false;
}

const chatStickyEl = useTemplateRef('chatStickyEl');
watch(split, () => {
	// 배치가 바뀌면 배너와 페이지 헤더의 높이를 바로 다시 잰다.
	pageEl.value?.refreshStickyLayout();
	chatStickyEl.value?.refresh();
}, { flush: 'post' });

const formEl = useTemplateRef('formEl');
const chatFormEl = useTemplateRef('chatFormEl');

// 設定が変わったらすぐ並びを変えたいので、変更を追える prefer.r を見る
const chatSide = computed(() => prefer.r['voiceCall.stageChatSide'].value);

function swapChatSide() {
	prefer.commit('voiceCall.stageChatSide', chatSide.value === 'right' ? 'left' : 'right');
}

// このページの入力欄はメッセージ入力だけ。送信ボタンと同じく、入力中のフォーカスを奪わない (ソフトウェアキーボードはフォーカスについてくる)
function keepChatInputFocus(ev: MouseEvent) {
	if (window.document.activeElement instanceof HTMLTextAreaElement) ev.preventDefault();
}

// 検索はメニューから開く。開いているあいだだけタブにも出し、いまどこにいるかを分かるようにする
const searchTab = computed(() => tab.value === 'search' ? [{
	key: 'search',
	title: i18n.ts.search,
	icon: 'ti ti-search',
}] : []);

const headerTabs = computed(() => room.value ? [{
	key: 'chat',
	title: i18n.ts._chat.messages,
	icon: 'ti ti-messages',
}, {
	key: 'members',
	title: i18n.ts._chat.members,
	icon: 'ti ti-users',
}, {
	key: 'info',
	title: i18n.ts.info,
	icon: 'ti ti-info-circle',
}, ...searchTab.value] : [{
	key: 'chat',
	title: i18n.ts._chat.messages,
	icon: 'ti ti-messages',
}, ...searchTab.value]);

// 参加バナーは誰かが通話中 (または relay が到達不能) のときだけ出す。誰も通話していなければ開始はヘッダーのボタンに任せる
const joinPanelVisible = computed(() => voiceCallState.participants.value.length > 0 || voiceCallState.providerUnavailable.value);

// ヘッダーの通話ボタン。参加バナーが出ていないとき (誰も通話していないメッセージタブ、またはバナーの無いほかのタブ) に出す
const showHeaderCall = computed(() => {
	if (!voiceCallState.available.value || voiceCallState.inThisCall.value) return false;
	return tab.value !== 'chat' || !joinPanelVisible.value;
});

// ヘッダーの通話ボタンは押すとすぐ通話を始める。マイクは保存された入/切をそのまま使い、通話中のマイクボタンで変える
async function startCallFromHeader() {
	await voiceCallState.join();
	// 通話に入れたときだけメッセージのタブへ。やめたり失敗したりしたのに読んでいたタブから追い出さない
	if (voiceCallState.inThisCall.value) tab.value = 'chat';
}

const headerActions = computed<PageHeaderItem[]>(() => [
	...(showHeaderCall.value ? [{
		icon: 'ti ti-phone',
		text: voiceCallState.participants.value.length > 0 ? i18n.ts._voiceCall.join : i18n.ts._voiceCall.start,
		handler: startCallFromHeader,
	}] : []),
	{
		icon: 'ti ti-dots',
		text: i18n.ts.menu,
		handler: showMenu,
	},
]);

definePage(computed(() => {
	const footerMetadata = props.mobileFooterInFlow ? { mobileFooterInFlow: true } : {};
	if (initialized.value) {
		if (user.value) {
			return {
				...footerMetadata,
				userName: user.value,
				title: user.value.name ? `${user.value.name} (@${user.value.username})` : `@${user.value.username}`,
				subtitle: `@${getAcct(user.value)}`,
				avatar: user.value,
			};
		} else if (room.value) {
			return {
				...footerMetadata,
				title: props.channelId ? `#${props.channels?.find(channel => channel.id === props.channelId)?.name ?? ''}` : room.value.name,
				subtitle: props.channelId ? room.value.name : undefined,
				titleAsMfm: !props.channelId,
				titleMfmAuthor: room.value.owner,
				roomAvatar: room.value,
			};
		} else {
			return {
				...footerMetadata,
				title: i18n.ts.directMessage,
			};
		}
	} else {
		return {
			...footerMetadata,
			title: i18n.ts.directMessage,
		};
	}
}));
</script>

<style lang="scss" module>
// スマートフォンの画面キーボードが出ているとき、ページ全体のスクロールアンカーがメッセージの増えた分だけ見える範囲を動かし、入力欄をキーボードの裏へ押しやる。
// 止めるのはページ全体の分だけで、メッセージの欄では止めない。止めると、読み返しているあいだに届いた分だけ読んでいた場所がずれる
:global(html):has(.chatTab),
:global(body):has(.chatTab) {
	overflow-anchor: none;
}

.joinBanner {
	margin-bottom: 24px;
}

.transition_x_move,
.transition_x_enterActive,
.transition_x_leaveActive {
	transition: opacity 0.2s cubic-bezier(0,.5,.5,1), transform 0.2s cubic-bezier(0,.5,.5,1) !important;
}

.transition_x_enterFrom,
.transition_x_leaveTo {
	opacity: 0;
	transform: translateY(80px);
}

.transition_x_leaveActive {
	position: absolute;
}

.root {
}

// ボタンは新しく読み込んだメッセージの上に残る。ブラウザのスクロールアンカーがボタンを基準にすると、読んでいた位置から読み込んだ先頭まで飛んでしまう
.moreRow {
	overflow-anchor: none;
}

.more {
	margin: 0 auto;
}

.historyEnd {
	overflow-anchor: none;
	text-align: center;
	font-size: 0.9em;
	opacity: 0.7;
}

.emptyActions {
	display: flex;
	flex-wrap: wrap;
	justify-content: center;
	gap: 8px;
}

// 일반 채팅과 분할 통화 모두 메시지만 스크롤하고 입력란은 아래에 둔다.
.single {
	height: calc(100cqh - var(--MI-stickyTop, 0px) - var(--MI-stickyBottom, 0px));

	.chatPane {
		display: flex;
		flex-direction: column;
		height: 100%;
		min-height: 0;
	}

	.chatScroller {
		--MI-stickyTop: 0px;
		--MI-stickyBottom: 0px;
	}
}

// 左右に並べるときは、ページヘッダーと下端の間 (スクロールしない高さ) にちょうど収める
.split {
	display: flex;
	height: calc(100cqh - var(--MI-stickyTop, 0px) - var(--MI-stickyBottom, 0px) - var(--voiceCallBottomSpacing, 0px));

	.stage {
		flex: 1 1 0;
	}

	.chatPane {
		position: relative;
		display: flex;
		flex: 0 1 400px;
		flex-direction: column;
		min-width: 320px;
		min-height: 0;
		border-left: solid 0.5px var(--MI_THEME-divider);
	}

	&.chatLeft .stage {
		order: 1;
	}

	&.chatLeft .chatPane {
		border-left: none;
		border-right: solid 0.5px var(--MI_THEME-divider);
	}
}

.chatScroller {
	display: flex;
	flex: 1;
	flex-direction: column-reverse;
	min-height: 0;
	overflow-y: scroll;
	overscroll-behavior: contain;
	container-type: inline-size;
	background: var(--MI_THEME-bg);
}

// メッセージの欄だけがスクロールするので、アイコンはページヘッダーではなく欄の上端を基準に貼り付ける
.ownScroller {
	--MI-stickyTop: 0px;
}

.paneFooter {
	flex-shrink: 0;
	padding-top: 8px;
	width: 100%;

	&.isFriendly {
		padding-bottom: calc(50px + var(--MI-mobileFooterSafeAreaBottom, env(safe-area-inset-bottom, 0px)));
	}
}

.formArea {
	position: relative;
}

// 入力欄の上に浮かべる。場所を取ると、出たり消えたりするたびに読んでいる場所が動いてしまう
.new {
	position: absolute;
	bottom: 100%;
	left: 0;
	width: 100%;
	padding-bottom: 8px;
	text-align: center;
	// 押せるのはボタンだけ。横の空いたところの下にあるメッセージは押せるままにする
	pointer-events: none;
}

.newButton {
	display: inline-block;
	margin: 0;
	padding: 0 12px;
	line-height: 32px;
	font-size: 12px;
	border-radius: 16px;
	pointer-events: auto;

	// 既定のままだとアクセント色の上にアクセント色で内側に描かれて見えない
	&:focus-visible {
		outline-offset: 2px;
	}
}

.newIcon {
	display: inline-block;
	margin-right: 8px;
}

.form {
	margin: 0 auto;
	width: 100%;
	max-width: 700px;

	// この幅からナビゲーションの縁に開閉ボタン (幅 20px、navbar.vue) が出て、端まで広がった入力欄に重なる
	@media (min-width: 1280px) {
		width: calc(100% - 40px);
	}
}

.fade-enter-active, .fade-leave-active {
	transition: opacity 0.1s;
}

.fade-enter-from, .fade-leave-to {
	transition: opacity 0.5s;
	opacity: 0;
}

// まとまりの2つ目以降の吹き出しは、前の吹き出しとの間を詰める
.stackedMessage {
	margin-top: calc(2px - var(--MI-margin));
}

.dateDivider {
	display: flex;
	font-size: 85%;
	align-items: center;
	justify-content: center;
	gap: 0.5em;
	opacity: 0.75;
	border: solid 0.5px var(--MI_THEME-divider);
	border-radius: 999px;
	width: fit-content;
	padding: 0.5em 1em;
	margin: 0 auto;
}

.narrowCall {
	position: relative;

	.stage {
		width: 100%;
	}

	.chatPane {
		position: fixed;
		z-index: 1100;
		inset: auto 0 var(--voiceCallBottomSpacing, 0px);
		box-sizing: border-box;
		width: 100%;
		min-width: 0;
		height: 72dvh;
		border: none;
		border-radius: calc(var(--MI-radius) + 8px) calc(var(--MI-radius) + 8px) 0 0;
		overflow: hidden;
		background: var(--MI_THEME-bg);
	}
}

// 暗くするのはステージの上だけ (inert にするのもステージだけ)
.sheetBackdrop {
	position: absolute;
	z-index: 1099;
	inset: 0;
	background: var(--MI_THEME-modalBg);
}

.sheetHeading {
	display: flex;
	justify-content: space-between;
	align-items: center;
	padding: 12px 16px;
	border-bottom: 1px solid var(--MI_THEME-divider);

	button {
		width: 32px;
		height: 32px;
	}
}

.chatCorner {
	position: absolute;
	z-index: 2;
	top: 12px;
	left: 12px;
	display: grid;
	place-items: center;
	width: 34px;
	height: 34px;
	border-radius: 8px;
	background: var(--MI_THEME-panelHighlight);

	&:hover {
		background: var(--MI_THEME-buttonHoverBg);
	}

	&.cornerRight {
		left: auto;
		right: 12px;
	}
}

// チャットを左右に移すボタンが一番上 (古い) のメッセージに重ならないよう、そのぶん空ける
.split:not(.narrowCall) .chatScroller {
	padding-top: calc(12px + 34px + 4px);
}
</style>
