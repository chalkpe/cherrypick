<!--
SPDX-FileCopyrightText: syuilo and misskey-project & noridev and cherrypick-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<div
	:class="[$style.root]"
	@dragover.stop="onDragover"
	@dragenter="onDragenter"
	@dragleave="onDragleave"
	@drop.stop="onDrop"
>
	<Transition
		:enterActiveClass="prefer.s.animation ? $style.transition_header_enterActive : ''"
		:enterFromClass="prefer.s.animation ? $style.transition_header_enterFrom : ''"
	>
		<header v-if="showForm" :class="$style.header">
			<div :class="$style.headerLeft">
				<button v-if="!fixed" :class="$style.cancel" class="_button" @click="cancel"><i class="ti ti-x"></i></button>
				<button ref="accountMenuEl" v-click-anime v-tooltip="i18n.ts.account" :class="[$style.account, { [$style.fixed]: fixed }]" class="_button" :disabled="posting || uploader.uploading.value" @click="openAccountMenu">
					<img :class="[$style.avatar, { [$style.square]: prefer.s.squareAvatars }]" :src="(postAccount ?? $i).avatarUrl"/>
				</button>
			</div>
			<div :class="$style.headerRight">
				<template v-if="!(targetChannel != null && fixed)">
					<button v-if="targetChannel == null && !props.updateMode" ref="visibilityButton" v-click-anime v-tooltip="i18n.ts.visibility" :class="['_button', $style.headerRightItem, $style.visibility]" @click="setVisibility">
						<span v-if="visibility === 'public'"><i class="ti ti-world"></i></span>
						<span v-if="visibility === 'home'"><i class="ti ti-home"></i></span>
						<span v-if="visibility === 'followers'"><i class="ti ti-lock"></i></span>
						<span v-if="visibility === 'specified'"><i class="ti ti-mail"></i></span>
						<span :class="$style.headerRightButtonText">{{ i18n.ts._visibility[visibility] }}</span>
					</button>
					<button v-else-if="targetChannel != null" class="_button" :class="[$style.headerRightItem, $style.visibility]" disabled>
						<span><i class="ti ti-device-tv"></i></span>
						<span :class="$style.headerRightButtonText">{{ targetChannel.name }}</span>
					</button>
				</template>
				<button v-if="!props.updateMode" v-click-anime v-tooltip="i18n.ts._visibility.disableFederation" class="_button" :class="[$style.headerRightItem, { [$style.danger]: localOnly }]" :disabled="targetChannel != null || visibility === 'specified'" @click="toggleLocalOnly">
					<span v-if="!localOnly"><i class="ti ti-rocket"></i></span>
					<span v-else><i class="ti ti-rocket-off"></i></span>
				</button>
				<button ref="otherSettingsButton" v-tooltip="i18n.ts.other" class="_button" :class="$style.headerRightItem" @click="showOtherSettings"><i class="ti ti-dots"></i></button>
				<div ref="submitButtonEl" :class="$style.submit">
					<button v-click-anime class="_button" :class="$style.submitButton" :disabled="!canPost" data-testid="post-form-submit" @click="post">
						<div :class="$style.submitInner">
							<template v-if="posted"></template>
							<template v-else-if="posting"><MkEllipsis/></template>
							<template v-else>{{ submitText }}</template>
							<i style="margin-left: 6px;" :class="submitIcon"></i>
						</div>
					</button>
					<button v-click-anime class="_button" style="margin-left: 2px;" :class="$style.submitButton" @click="showPostMenu">
						<div :class="$style.submitInnerMenu">
							<i class="ti ti-caret-down-filled"></i>
						</div>
					</button>
				</div>
			</div>
		</header>
	</Transition>
	<div v-if="quoteId && showForm" :class="$style.withQuote"><i class="ti ti-quote"></i> {{ i18n.ts.quoteAttached }}<button class="_button" @click="quoteId = null; renoteTargetNote = null;"><i class="ti ti-x"></i></button></div>
	<MkEventEditor v-if="event && showForm" :key="draftRestoreVersion" v-model="event" @destroyed="event = null"/>
	<div v-if="visibility === 'specified' && showForm && !props.updateMode" :class="$style.toSpecified">
		<span style="margin-right: 8px;">{{ i18n.ts.recipient }}</span>
		<div :class="$style.visibleUsers">
			<span v-for="u in visibleUsers" :key="u.id" :class="$style.visibleUser">
				<MkAcct :user="u"/>
				<button class="_button" style="padding: 4px 8px;" @click="removeVisibleUser(u)"><i class="ti ti-x"></i></button>
			</span>
			<button class="_buttonPrimary" style="padding: 4px; border-radius: 8px;" @click="addVisibleUser"><i class="ti ti-plus ti-fw"></i></button>
		</div>
	</div>
	<MkInfo v-if="unavailableRecipientIds.length > 0" warn>
		{{ i18n.tsx._postForm.unavailableDraftRecipients({ count: unavailableRecipientIds.length }) }}
		<button type="button" class="_textButton" @click="unavailableRecipientIds = []">{{ i18n.ts._postForm.removeUnavailableDraftRecipients }}</button>
	</MkInfo>
	<MkInfo v-if="!store.r.tips.value.postForm && showForm" :class="$style.showHowToUse" closable @close="closeTip('postForm')">
		<button class="_textButton" @click="showTour">{{ i18n.ts._postForm.showHowToUse }}</button>
	</MkInfo>
	<MkInfo v-if="scheduledAt != null" :class="$style.scheduledAt">
		<I18n :src="i18n.ts.scheduleToPostOnX" tag="span">
			<template #x>
				<MkTime :time="scheduledAt" :mode="'detail'" style="font-weight: bold;"/>
			</template>
		</I18n> - <button class="_textButton" @click="cancelSchedule()">{{ i18n.ts.cancel }}</button>
	</MkInfo>
	<MkInfo v-if="scheduledNoteDelete != null" warn :class="$style.scheduledAt">
		<I18n :src="i18n.ts.scheduledToDeleteOnX" tag="span">
			<template #x>
				<MkTime v-if="scheduledDeleteAt" :key="scheduledDeleteAt" :time="scheduledDeleteAt" :mode="'detail'" style="font-weight: bold;"/>
			</template>
		</I18n> - <button class="_textButton" @click="cancelScheduleDelete()">{{ i18n.ts.cancel }}</button>
	</MkInfo>
	<MkInfo v-if="hasNotSpecifiedMentions && showForm && !props.updateMode" warn :class="$style.hasNotSpecifiedMentions">{{ i18n.ts.notSpecifiedMentionWarning }} - <button class="_textButton" @click="addMissingMention()">{{ i18n.ts.add }}</button></MkInfo>
	<!-- 아래 CW·본문·해시태그 입력란의 name="search": iOS 27 Safari가 placeholder·주변 텍스트를 주소록 필드로 오인해 연락처 자동 완성을 띄우고 키보드 추천을 가리는 현상을 노트 작성 화면에서 억제한다 (autocomplete="off"만으로는 효과 없음). input의 autocomplete="off"는 Chrome·Firefox가 같은 이름으로 저장된 입력 기록을 제안하지 않도록 설정한다 -->
	<div v-show="useCw && showForm" :class="$style.cwOuter">
		<input ref="cwInputEl" v-model="cw" name="search" autocomplete="off" :class="$style.cw" :placeholder="i18n.ts.annotation" @keydown="onKeydown" @keyup="onKeyup" @paste="pastePlainTextInsteadOfUriList" @compositionend="onCompositionEnd">
		<div v-if="maxCwTextLength - cwTextLength < 20" :class="['_acrylic', $style.cwTextCount, { [$style.cwTextOver]: cwTextLength > maxCwTextLength }]">{{ maxCwTextLength - cwTextLength }}</div>
		<button class="_button" :class="$style.cwSwapButton" @click="swapCwText">
			<i class="ti ti-switch-vertical"></i>
		</button>
	</div>
	<div :class="[$style.textOuter, { [$style.withCw]: useCw, [$style.showForm]: !showForm }]">
		<div v-if="targetChannel" :class="$style.colorBar" :style="{ background: targetChannel.color }"></div>
		<textarea ref="textareaEl" v-model="text" name="search" :class="[$style.text]" :disabled="posting || posted" :readonly="textAreaReadOnly" :placeholder="placeholder" data-testid="post-form-text" @click="formClick" @keydown="onKeydown" @keyup="onKeyup" @paste="onPaste" @compositionupdate="onCompositionUpdate" @compositionend="onCompositionEnd"></textarea>
		<div v-if="maxTextLength - textLength < 100" :class="['_acrylic', $style.textCount, { [$style.textOver]: textLength > maxTextLength }]">{{ maxTextLength - textLength }}</div>
	</div>
	<input v-show="withHashtags && showForm" ref="hashtagsInputEl" v-model="hashtags" name="search" autocomplete="off" :class="$style.hashtags" :placeholder="i18n.ts.hashtags" list="hashtags" @paste="pastePlainTextInsteadOfUriList">
	<XPostFormAttaches v-if="showForm" v-model="files" :getAccountToken="getAttachmentAccountToken" @detach="detachFile" @changeSensitive="updateFileSensitive" @changeName="updateFileName"/>
	<div v-if="uploader.items.value.length > 0" style="padding: 12px;">
		<MkTip k="postFormUploader" style="margin-bottom: 10px;">
			{{ i18n.ts._postForm.uploaderTip }}
		</MkTip>
		<MkUploaderItems :items="uploader.items.value" :isItemSensitive="uploader.isItemSensitive" @showMenu="(item, ev) => showPerUploadItemMenu(item, ev)" @showMenuViaContextmenu="(item, ev) => showPerUploadItemMenuViaContextmenu(item, ev)"/>
	</div>
	<MkPollEditor v-if="poll && !props.updateMode && showForm" :key="draftRestoreVersion" v-model="poll" @destroyed="poll = null"/>
	<MkScheduledNoteDelete v-if="scheduledNoteDelete" :key="draftRestoreVersion" v-model="scheduledNoteDelete" @destroyed="scheduledNoteDelete = null"/>
	<MkDeliveryTargetEditor v-if="deliveryTargets && !props.updateMode" v-model="deliveryTargets" @destroyed="deliveryTargets = null"/>
	<MkNotePreview v-if="showPreview && showForm" v-show="textLength > 0" :class="$style.preview" :text="text" :files="files" :poll="poll ?? undefined" :useCw="useCw" :cw="cw" :user="postAccount ?? $i" :showProfile="showProfilePreview"/>
	<div v-if="showingOptions && showForm" style="padding: 8px 16px;">
	</div>
	<Transition
		:enterActiveClass="prefer.s.animation ? $style.transition_footer_enterActive : ''"
		:enterFromClass="prefer.s.animation ? $style.transition_footer_enterFrom : ''"
	>
		<footer v-if="showForm" ref="footerEl" :class="$style.footer">
			<div :class="$style.footerLeft">
				<button v-tooltip="i18n.ts.attachFile + ' (' + i18n.ts.upload + ')'" class="_button" :class="$style.footerButton" @click="chooseFileFromPc"><i class="ti ti-photo-plus"></i></button>
				<button v-tooltip="i18n.ts.attachFile + ' (' + i18n.ts.fromDrive + ')'" class="_button" :class="$style.footerButton" @click="chooseFileFromDrive"><i class="ti ti-cloud-download"></i></button>
				<button v-if="!props.updateMode" v-tooltip="i18n.ts.poll" class="_button" :class="[$style.footerButton, { [$style.footerButtonActive]: poll }]" @click="togglePoll"><i class="ti ti-chart-arrows"></i></button>
				<button v-tooltip="i18n.ts.useCw" class="_button" :class="[$style.footerButton, { [$style.footerButtonActive]: useCw }]" @click="useCw = !useCw"><i class="ti ti-eye-off"></i></button>
				<button v-tooltip="i18n.ts.hashtags" class="_button" :class="[$style.footerButton, { [$style.footerButtonActive]: withHashtags }]" @click="withHashtags = !withHashtags"><i class="ti ti-hash"></i></button>
				<button v-tooltip="i18n.ts.mention" class="_button" :class="$style.footerButton" @click="insertMention"><i class="ti ti-at"></i></button>
				<button v-tooltip="i18n.ts.event" class="_button" :class="$style.footerButton" @click="toggleEvent"><i class="ti ti-calendar"></i></button>
				<button v-if="showAddMfmFunction" v-tooltip="i18n.ts.addMfmFunction" class="_button" :class="$style.footerButton" @click="insertMfmFunction"><i class="ti ti-palette"></i></button>
				<button v-if="postFormActions.length > 0" v-tooltip="i18n.ts.plugins" class="_button" :class="$style.footerButton" @click="showActions"><i class="ti ti-plug"></i></button>
			</div>
			<div :class="$style.footerRight">
				<button v-tooltip="i18n.ts.emoji" :class="['_button', $style.footerButton]" @click="insertEmoji"><i class="ti ti-mood-happy"></i></button>
			</div>
		</footer>
	</Transition>
	<datalist v-if="showForm" id="hashtags">
		<option v-for="hashtag in recentHashtags" :key="hashtag" :value="hashtag"></option>
	</datalist>
</div>
</template>

<script lang="ts" setup>
import { watch, nextTick, onMounted, defineAsyncComponent, provide, shallowRef, ref, computed, useTemplateRef, onUnmounted } from 'vue';
import * as mfm from 'mfc-js';
import * as Misskey from 'cherrypick-js';
import insertTextAtCursor from 'insert-text-at-cursor';
import { toASCII } from 'punycode.js';
import autosize from 'autosize';
import { host, url } from '@@/js/config.js';
import { erase, unique } from '@@/js/array.js';
import MkUploaderItems from './MkUploaderItems.vue';
import type { ShallowRef } from 'vue';
import type { PostFormProps, StoredDrafts } from '@/types/post-form.js';
import type { MenuItem } from '@/types/menu.js';
import type { PollEditorModelValue } from '@/components/MkPollEditor.vue';
import type { UploadAccount, UploaderItem } from '@/composables/use-uploader.js';
import type { DeleteScheduleEditorModelValue } from '@/components/MkScheduledNoteDelete.vue';
import type { DeliveryTargetEditorModelValue } from '@/components/MkDeliveryTargetEditor.vue';
import { parseMfmCached } from '@/utility/mfm-cache.js';
import MkNotePreview from '@/components/MkNotePreview.vue';
import XPostFormAttaches from '@/components/MkPostFormAttaches.vue';
import XTextCounter from '@/components/MkPostForm.TextCounter.vue';
import XSigninDialog from '@/components/MkSigninDialog.vue';
import MkPollEditor from '@/components/MkPollEditor.vue';
import MkEventEditor from '@/components/MkEventEditor.vue';
import MkScheduledNoteDelete from '@/components/MkScheduledNoteDelete.vue';
import { extractMentions } from '@/utility/extract-mentions.js';
import { formatTimeString } from '@/utility/format-time-string.js';
import { pastePlainTextInsteadOfUriList } from '@/utility/paste-plain-text.js';
import { Autocomplete } from '@/utility/autocomplete.js';
import * as os from '@/os.js';
import { misskeyApi } from '@/utility/misskey-api.js';
import { fetchUsersByIds } from '@/utility/fetch-users-by-ids.js';
import { chooseDriveFile } from '@/utility/drive.js';
import { store } from '@/store.js';
import MkInfo from '@/components/MkInfo.vue';
import { i18n } from '@/i18n.js';
import { instance } from '@/instance.js';
import { ensureSignin, notesCount, incNotesCount } from '@/i.js';
import { clampNoteVisibility, nextNoteVisibility } from '@/utility/note-visibility-limit.js';
import { getAccountMenu } from '@/accounts.js';
import { getPostAccountToken, getStoredPostAccount } from '@/utility/post-account-token.js';
import { deepClone } from '@/utility/clone.js';
import MkRippleEffect from '@/components/MkRippleEffect.vue';
import { miLocalStorage } from '@/local-storage.js';
import { claimAchievement } from '@/utility/achievements.js';
import { emojiPicker } from '@/utility/emoji-picker.js';
import { mfmFunctionPicker, insertMfmFunction as insertMfmTag } from '@/utility/mfm-function-picker.js';
import { prefer } from '@/preferences.js';
import { getPluginHandlers } from '@/plugin.js';
import { DI } from '@/di.js';
import { globalEvents } from '@/events.js';
import { checkDragDataType, getDragData } from '@/drag-and-drop.js';
import { useUploader, isAlwaysMarkNsfw } from '@/composables/use-uploader.js';
import { startTour } from '@/utility/tour.js';
import { closeTip } from '@/tips.js';
import { haptic } from '@/utility/haptic.js';
import * as sound from '@/utility/sound.js';
import MkDeliveryTargetEditor from '@/components/MkDeliveryTargetEditor.vue';

const $i = ensureSignin();

const props = withDefaults(defineProps<PostFormProps & {
	fixed?: boolean;
	autofocus?: boolean;
	freezeAfterPosted?: boolean;
	mock?: boolean;
}>(), {
	initialVisibleUsers: () => [],
	autofocus: false,
	mock: false,
	initialLocalOnly: undefined,
});

provide(DI.mock, props.mock);

const emit = defineEmits<{
	(ev: 'posted'): void;
	(ev: 'cancel'): void;
	(ev: 'esc'): void;

	// Mock用
	(ev: 'fileChangeSensitive', fileId: string, to: boolean): void;
}>();

const textareaEl = useTemplateRef('textareaEl');
const cwInputEl = useTemplateRef('cwInputEl');
const hashtagsInputEl = useTemplateRef('hashtagsInputEl');
const visibilityButton = useTemplateRef('visibilityButton');
const otherSettingsButton = useTemplateRef('otherSettingsButton');
const accountMenuEl = useTemplateRef('accountMenuEl');
const footerEl = useTemplateRef('footerEl');
const submitButtonEl = useTemplateRef('submitButtonEl');

const showForm = ref(false);

const posting = ref(false);
const postAccount = ref<Misskey.entities.MeDetailed | null>(null);
const postingAccount = computed(() => postAccount.value ?? $i);
const postAccountId = computed(() => postingAccount.value.id);
const attachmentAccountId = ref($i.id);
let recipientsRevision = 0;
const posted = ref(false);
const text = ref(props.initialText ?? '');
const files = ref(props.initialFiles ?? ([] as Misskey.entities.DriveFile[]));
const poll = ref<PollEditorModelValue | null>(null);
const event = ref<any>(null);
const useCw = ref<boolean>(!!props.initialCw);
const showPreview = ref(prefer.s.showPreview);
const showProfilePreview = ref(prefer.s.showProfilePreview);
watch(showPreview, () => prefer.commit('showPreview', showPreview.value));
watch(showProfilePreview, () => prefer.commit('showProfilePreview', showProfilePreview.value));
const showAddMfmFunction = ref(prefer.s.enableQuickAddMfmFunction);
watch(showAddMfmFunction, () => prefer.commit('enableQuickAddMfmFunction', showAddMfmFunction.value));
const cw = ref<string | null>(props.initialCw ?? null);
const localOnly = ref(props.initialLocalOnly ?? (prefer.s.rememberNoteVisibility ? store.s.localOnly : prefer.s.defaultNoteLocalOnly));
const requestedVisibility = ref(props.initialVisibility ?? (prefer.s.rememberNoteVisibility ? store.s.visibility : prefer.s.defaultNoteVisibility));
const visibleUsers = ref<Misskey.entities.UserLite[]>([]);
const unavailableRecipientIds = ref<string[]>([]);
if (props.initialVisibleUsers) {
	props.initialVisibleUsers.forEach(u => pushVisibleUser(u));
}
const reactionAcceptance = ref(store.s.reactionAcceptance);
const scheduledAt = ref<number | null>(null);
const draghover = ref(false);
const quoteId = ref<string | null>(null);
const hasNotSpecifiedMentions = ref(false);
const recentHashtags = ref(JSON.parse(miLocalStorage.getItem('hashtags') ?? '[]'));
const imeText = ref('');
const showingOptions = ref(false);
const disableRightClick = ref(false);
const saveToDraft = ref(false);
const textAreaReadOnly = ref(false);
const justEndedComposition = ref(false);
const renoteTargetNote: ShallowRef<PostFormProps['renote'] | null> = shallowRef(props.renote);
const replyTargetNote: ShallowRef<PostFormProps['reply'] | null> = shallowRef(props.reply);
const targetChannel = shallowRef(props.channel);
const visibility = computed({
	get: () => targetChannel.value ? 'public' as const : clampNoteVisibility(requestedVisibility.value, postingAccount.value.noteVisibilityLimit ?? 'none', postingAccount.value.isSilenced),
	set: (value: typeof Misskey.noteVisibilities[number]) => {
		requestedVisibility.value = targetChannel.value ? 'public' : clampNoteVisibility(value, postingAccount.value.noteVisibilityLimit ?? 'none', postingAccount.value.isSilenced);
	},
});
const deliveryTargets = ref<DeliveryTargetEditorModelValue | null>(null);

const serverDraft = ref<{ id: string; accountId: string } | null>(null);
const draftRestoreVersion = ref(0);
const postFormActions = getPluginHandlers('post_form_action');

const scheduledNoteDelete = ref<DeleteScheduleEditorModelValue | null>(null);
const scheduledDeleteAt = computed(() => {
	if (scheduledNoteDelete.value?.deleteAt) return scheduledNoteDelete.value.deleteAt;
	else if (scheduledNoteDelete.value?.deleteAfter) return Date.now() + scheduledNoteDelete.value.deleteAfter;
	return null;
});

const uploader = useUploader({
	multiple: true,
	// 업로드 전 화면의 민감 표시도 게시 계정(= 업로드 계정) 기준으로 판정한다
	getSensitiveAccount: () => ({ alwaysMarkNsfw: isAlwaysMarkNsfw(postAccount.value ?? $i) }),
});

onUnmounted(() => {
	recipientsRevision++;
	uploader.dispose();
});

uploader.events.on('itemUploaded', ctx => {
	attachmentAccountId.value = ctx.accountId;
	files.value.push(ctx.item.uploaded!);
	uploader.removeItem(ctx.item);
});

const draftKey = computed((): string => {
	let key = targetChannel.value ? `channel:${targetChannel.value.id}` : '';

	if (renoteTargetNote.value) {
		key += `renote:${renoteTargetNote.value.id}`;
	} else if (replyTargetNote.value) {
		key += `reply:${replyTargetNote.value.id}`;
	} else {
		key += `note:${$i.id}`;
	}

	return key;
});

const placeholder = computed((): string => {
	let postTo: string;
	postTo = '[' + i18n.ts._visibility[visibility.value] + '] ';

	if (!$i) {
		return i18n.ts._postForm.signinRequiredPlaceholder;
	} else if (renoteTargetNote.value) {
		return postTo + i18n.ts._postForm.quotePlaceholder;
	} else if (replyTargetNote.value) {
		return postTo + i18n.ts._postForm.replyPlaceholder;
	} else if (targetChannel.value) {
		return postTo + i18n.ts._postForm.channelPlaceholder;
	} else {
		const xs = [
			i18n.ts._postForm._placeholders.a,
			i18n.ts._postForm._placeholders.b,
			i18n.ts._postForm._placeholders.c,
			i18n.ts._postForm._placeholders.d,
			i18n.ts._postForm._placeholders.e,
			i18n.ts._postForm._placeholders.f,
		];
		return postTo + xs[Math.floor(Math.random() * xs.length)];
	}
});

const submitText = computed((): string => {
	return !$i
		? i18n.ts.login
		: saveToDraft.value
			? i18n.ts.draft
			: scheduledAt.value != null
				? i18n.ts.schedule
				: renoteTargetNote.value
					? i18n.ts.quote
					: replyTargetNote.value
						? i18n.ts.reply
						: props.updateMode
							? i18n.ts.edit
							: prefer.s.renameTheButtonInPostFormToNya
								? i18n.ts.nya
								: i18n.ts.note;
});

const submitIcon = computed((): string => {
	return posted.value ? 'ti ti-check' : scheduledAt.value != null ? 'ti ti-calendar-time' : saveToDraft.value ? 'ti ti-pencil-minus' : replyTargetNote.value ? 'ti ti-arrow-back-up' : renoteTargetNote.value ? 'ti ti-quote' : props.updateMode ? 'ti ti-pencil' : prefer.s.renameTheButtonInPostFormToNya ? 'ti ti-paw-filled' : 'ti ti-send';
});

const textLength = computed((): number => {
	return (text.value + imeText.value).length;
});

const maxTextLength = computed((): number => {
	return instance ? instance.maxNoteTextLength : 1000;
});

const cwTextLength = computed((): number => {
	return cw.value?.length ?? 0;
});

const maxCwTextLength = 100;

const canPost = computed((): boolean => {
	return !props.mock && !posting.value && !posted.value && !uploader.uploading.value && (uploader.items.value.length === 0 || uploader.readyForUpload.value) &&
		unavailableRecipientIds.value.length === 0 &&
		(
			1 <= textLength.value ||
			1 <= files.value.length ||
			1 <= uploader.items.value.length ||
			poll.value != null ||
			event.value != null ||
			renoteTargetNote.value != null ||
			quoteId.value != null
		) &&
		(textLength.value <= maxTextLength.value) &&
		(
			useCw.value ?
				(
					cw.value != null && cw.value.trim() !== '' &&
					cwTextLength.value <= maxCwTextLength
				) : true
		) &&
		(files.value.length <= 16) &&
		(!poll.value || poll.value.choices.length >= 2);
});

// cannot save pure renote as draft
const canSaveAsServerDraft = computed((): boolean => {
	return canPost.value && (textLength.value > 0 || files.value.length > 0 || uploader.items.value.length > 0 || poll.value != null || event.value != null);
});

const withHashtags = store.model('postFormWithHashtags');
const hashtags = store.model('postFormHashtags');

watch(text, () => {
	checkMissingMention();
}, { immediate: true });

watch(visibility, () => {
	checkMissingMention();
}, { immediate: true });

watch(visibleUsers, () => {
	checkMissingMention();
}, {
	deep: true,
});

if (targetChannel.value) {
	visibility.value = 'public';
	localOnly.value = true; // TODO: チャンネルが連合するようになった折には消す
}

// 公開以外へのリプライ時は元の公開範囲を引き継ぐ
if (replyTargetNote.value && ['home', 'followers', 'specified'].includes(replyTargetNote.value.visibility)) {
	if (replyTargetNote.value.visibility === 'home' && visibility.value === 'followers') {
		visibility.value = 'followers';
	} else if (['home', 'followers'].includes(replyTargetNote.value.visibility) && visibility.value === 'specified') {
		visibility.value = 'specified';
	} else {
		visibility.value = replyTargetNote.value.visibility;
	}

	if (visibility.value === 'specified') {
		if (replyTargetNote.value.visibleUserIds) {
			const revision = recipientsRevision;
			misskeyApi('users/show', {
				userIds: replyTargetNote.value.visibleUserIds.filter(uid => uid !== $i.id && uid !== replyTargetNote.value?.userId),
			}).then(users => {
				if (recipientsRevision !== revision) return;
				users.forEach(u => pushVisibleUser(u));
			});
		}

		if (replyTargetNote.value.userId !== $i.id) {
			pushVisibleUser(replyTargetNote.value.user);
		}
	}
}

if (props.specified) {
	visibility.value = 'specified';
	pushVisibleUser(props.specified);
}

// keep cw when reply
if (prefer.s.keepCw && replyTargetNote.value && replyTargetNote.value.cw) {
	useCw.value = true;
	cw.value = replyTargetNote.value.cw;
}

function watchForDraft() {
	watch([visibleUsers, unavailableRecipientIds], () => saveDraft(), { deep: true });
	watch(text, () => saveDraft());
	watch(useCw, () => saveDraft());
	watch(cw, () => saveDraft());
	watch(disableRightClick, () => saveDraft());
	watch(saveToDraft, () => saveDraft());
	watch(poll, () => saveDraft());
	watch(event, () => saveDraft());
	watch(files, () => saveDraft(), { deep: true });
	watch(visibility, () => saveDraft());
	watch(localOnly, () => saveDraft());
	watch(quoteId, () => saveDraft());
	watch(reactionAcceptance, () => saveDraft());
	watch(scheduledAt, () => saveDraft());
	watch(scheduledNoteDelete, () => saveDraft());
	watch(deliveryTargets, () => saveDraft(), { deep: true });
}

function checkMissingMention() {
	if (visibility.value === 'specified') {
		const ast = parseMfmCached(text.value);

		for (const x of extractMentions(ast)) {
			if (!visibleUsers.value.some(u => (u.username === x.username) && (u.host === x.host))) {
				hasNotSpecifiedMentions.value = true;
				return;
			}
		}
	}
	hasNotSpecifiedMentions.value = false;
}

function addMissingMention() {
	const token = getPostAccountToken(postAccount.value?.id);
	if (token === null || posting.value) return;
	const revision = recipientsRevision;
	const accountId = postAccountId.value;
	const ast = parseMfmCached(text.value);

	for (const x of extractMentions(ast)) {
		if (!visibleUsers.value.some(u => (u.username === x.username) && (u.host === x.host))) {
			misskeyApi('users/show', { username: x.username, host: x.host }, token).then(user => {
				if (recipientsRevision === revision && postAccountId.value === accountId) pushVisibleUser(user);
			});
		}
	}
}

function swapCwText() {
	if (useCw.value) {
		// textの一行目を取り出す
		const temp = text.value.split(/\r?\n/).join(' ');
		text.value = cw.value ?? '';
		cw.value = temp;
	}
}

function togglePoll() {
	if (poll.value) {
		poll.value = null;
	} else {
		poll.value = {
			choices: ['', ''],
			multiple: false,
			expiresAt: null,
			expiredAfter: null,
		};
	}
}

function toggleEvent() {
	if (event.value) {
		event.value = null;
	} else {
		event.value = {
			title: '',
			start: (new Date()).getTime(),
			end: null,
			metadata: {} as Record<string, never>,
		};
	}
}

function addTag(tag: string) {
	if (textareaEl.value) insertTextAtCursor(textareaEl.value, ` #${tag} `);
}

function focus() {
	if (textareaEl.value) {
		textareaEl.value.focus();
		textareaEl.value.setSelectionRange(textareaEl.value.value.length, textareaEl.value.value.length);
	}
}

function chooseFileFromPc(ev: MouseEvent) {
	if (props.mock || posting.value) return;

	os.chooseFileFromPc({ multiple: true }).then(files => {
		if (files.length === 0 || posting.value) return;
		uploader.addFiles(files);
	});
}

function hasAttachmentsFromAnotherAccount(accountId: string) {
	return files.value.length > 0 && attachmentAccountId.value !== accountId;
}

function getAttachmentAccountToken() {
	if (posting.value) return null;
	if (hasAttachmentsFromAnotherAccount(postAccountId.value)) {
		os.alert({ type: 'warning', text: i18n.ts._postForm.attachmentAccountMismatch });
		return null;
	}
	return getPostAccountToken(postAccount.value?.id);
}

function chooseFileFromDrive(ev: MouseEvent) {
	if (props.mock || posting.value) return;

	const accountId = postAccountId.value;
	const token = getAttachmentAccountToken();
	if (token === null) return;

	chooseDriveFile({ multiple: true, token }).then(driveFiles => {
		if (posting.value || postAccountId.value !== accountId) return;
		attachmentAccountId.value = accountId;
		files.value.push(...driveFiles);
	});
}

function detachFile(id: string) {
	if (posting.value) return;
	files.value = files.value.filter(x => x.id !== id);
}

function updateFileSensitive(file: Misskey.entities.DriveFile, sensitive: boolean) {
	if (props.mock) {
		emit('fileChangeSensitive', file.id, sensitive);
	}
	const attached = files.value.find(x => x.id === file.id);
	if (attached) attached.isSensitive = sensitive;
}

function updateFileName(file: Misskey.entities.DriveFile, name: string) {
	const attached = files.value.find(x => x.id === file.id);
	if (attached) attached.name = name;
}

function setVisibility() {
	if (targetChannel.value) {
		visibility.value = 'public';
		localOnly.value = true; // TODO: チャンネルが連合するようになった折には消す
		return;
	}

	const { dispose } = os.popup(defineAsyncComponent(() => import('@/components/MkVisibilityPicker.vue')), {
		currentVisibility: visibility.value,
		isSilenced: postingAccount.value.isSilenced,
		noteVisibilityLimit: postingAccount.value.noteVisibilityLimit ?? 'none',
		anchorElement: visibilityButton.value,
		...(replyTargetNote.value ? { isReplyVisibilitySpecified: replyTargetNote.value.visibility === 'specified' } : {}),
	}, {
		changeVisibility: v => {
			visibility.value = v;
			if (prefer.s.rememberNoteVisibility) {
				store.set('visibility', visibility.value);
			}
		},
		closed: () => dispose(),
	});
}

async function toggleLocalOnly() {
	if (targetChannel.value) {
		visibility.value = 'public';
		localOnly.value = true; // TODO: チャンネルが連合するようになった折には消す
		return;
	}

	const neverShowInfo = miLocalStorage.getItem('neverShowLocalOnlyInfo');

	if (!localOnly.value && neverShowInfo !== 'true') {
		const confirm = await os.actions({
			type: 'question',
			title: i18n.ts.disableFederationConfirm,
			text: i18n.ts.disableFederationConfirmWarn,
			actions: [
				{
					value: 'ok' as const,
					text: i18n.ts.disableFederationOk,
				},
				{
					value: 'neverShow' as const,
					text: `${i18n.ts.disableFederationOk} (${i18n.ts.neverShow})`,
					danger: true,
				},
				{
					value: 'cancel' as const,
					text: i18n.ts.cancel,
					primary: true,
				},
			],
		});

		if (confirm.canceled) return;
		if (confirm.result === 'cancel') return;

		if (confirm.result === 'neverShow') {
			miLocalStorage.setItem('neverShowLocalOnlyInfo', 'true');
		}
	}

	localOnly.value = !localOnly.value;
	if (prefer.s.rememberNoteVisibility) {
		store.set('localOnly', localOnly.value);
	}
}

async function toggleReactionAcceptance() {
	const select = await os.select({
		title: i18n.ts.reactionAcceptance,
		items: [
			{ value: null, label: i18n.ts.all },
			{ value: 'likeOnlyForRemote' as const, label: i18n.ts.likeOnlyForRemote },
			{ value: 'nonSensitiveOnly' as const, label: i18n.ts.nonSensitiveOnly },
			{ value: 'nonSensitiveOnlyForLocalLikeOnlyForRemote' as const, label: i18n.ts.nonSensitiveOnlyForLocalLikeOnlyForRemote },
			{ value: 'likeOnly' as const, label: i18n.ts.likeOnly },
		],
		default: reactionAcceptance.value,
	});
	if (select.canceled) return;
	reactionAcceptance.value = select.result;
}

//#region その他の設定メニューpopup
function showOtherSettings() {
	let reactionAcceptanceIcon = 'ti ti-icons';
	let reactionAcceptanceCaption = '';

	switch (reactionAcceptance.value) {
		case 'likeOnly':
			reactionAcceptanceIcon = 'ti ti-heart _love';
			reactionAcceptanceCaption = i18n.ts.likeOnly;
			break;

		case 'likeOnlyForRemote':
			reactionAcceptanceIcon = 'ti ti-heart-plus';
			reactionAcceptanceCaption = i18n.ts.likeOnlyForRemote;
			break;

		case 'nonSensitiveOnly':
			reactionAcceptanceCaption = i18n.ts.nonSensitiveOnly;
			break;

		case 'nonSensitiveOnlyForLocalLikeOnlyForRemote':
			reactionAcceptanceCaption = i18n.ts.nonSensitiveOnlyForLocalLikeOnlyForRemote;
			break;

		default:
			reactionAcceptanceCaption = i18n.ts.all;
			break;
	}

	const menuItems = [{
		type: 'component',
		component: XTextCounter,
		props: {
			textLength: textLength,
		},
	}, { type: 'divider' }, {
		icon: reactionAcceptanceIcon,
		text: i18n.ts.reactionAcceptance,
		caption: reactionAcceptanceCaption,
		action: () => {
			toggleReactionAcceptance();
		},
	}, ...(!props.updateMode ? [{
		icon: 'ti ti-truck-delivery',
		text: i18n.ts._deliveryTargetControl.deliveryTargetControl,
		action: () => {
			toggleDeliveryTargets();
		},
	}] : []), { type: 'divider' }, /*{
		type: 'button',
		text: i18n.ts._drafts.saveToDraft,
		icon: 'ti ti-cloud-upload',
		action: async () => {
			if (!canSaveAsServerDraft.value) {
				return os.alert({
					type: 'error',
					text: i18n.ts._drafts.cannotCreateDraft,
				});
			}
			saveServerDraft();
		},
	}, */...((postAccount.value ?? $i).policies.scheduledNoteLimit > 0 ? [{
		icon: 'ti ti-calendar-time',
		text: i18n.ts.schedulePost + '...',
		action: () => {
			schedule();
		},
	}] : []), {
		icon: 'ti ti-clock-hour-9',
		text: i18n.ts.scheduledNoteDelete + '...',
		action: () => {
			toggleScheduledNoteDelete();
		},
	}, { type: 'divider' }, {
		icon: 'ti ti-help-circle',
		text: i18n.ts._mfc.cheatSheet,
		action: () => {
			openMfmCheatSheet();
		},
	}, { type: 'divider' }, {
		type: 'parent',
		icon: 'ti ti-eye',
		text: i18n.ts.preview,
		children: [{
			type: 'switch',
			text: i18n.ts.previewNoteText,
			icon: 'ti ti-eye',
			ref: showPreview,
		}, {
			type: 'switch',
			text: i18n.ts.previewNoteProfile,
			icon: 'ti ti-user-circle',
			ref: showProfilePreview,
		}],
	}, {
		icon: 'ti ti-trash',
		text: i18n.ts.reset,
		danger: true,
		action: async () => {
			if (props.mock) return;
			const { canceled } = await os.confirm({
				type: 'question',
				text: i18n.ts.resetAreYouSure,
			});
			if (canceled) return;
			clear();
		},
	}] satisfies MenuItem[];

	os.popupMenu(menuItems, otherSettingsButton.value);
}
//#endregion

function pushVisibleUser(user: Misskey.entities.UserLite) {
	if (!visibleUsers.value.some(u => u.username === user.username && u.host === user.host)) {
		visibleUsers.value.push(user);
	}
}

async function loadDraftRecipients(ids: string[], token: string | undefined) {
	const recipients = ids.length === 0 ? [] : await fetchUsersByIds(ids, token).catch(() => []);
	const resolvedIds = new Set(recipients.map(user => user.id));
	return { recipients, unavailableIds: ids.filter(id => !resolvedIds.has(id)) };
}

function selectPostUser(options: { localOnly?: boolean; includeSelf?: boolean; } = {}) {
	const token = getPostAccountToken(postAccount.value?.id);
	if (token === null) return;
	const id = postAccountId.value;
	const revision = recipientsRevision;
	return os.selectUser({ ...options, account: token == null ? undefined : { id, token } }).then(user =>
		postAccountId.value === id && recipientsRevision === revision && !posting.value ? user : undefined,
	);
}

function addVisibleUser() {
	if (posting.value) return;
	selectPostUser()?.then(user => {
		if (!user) return;
		pushVisibleUser(user);

		if (!text.value.toLowerCase().includes(`@${user.username.toLowerCase()}`)) {
			text.value = `@${Misskey.acct.toString(user)} ${text.value}`;
		}
	});
}

function removeVisibleUser(user: Misskey.entities.UserLite) {
	visibleUsers.value = erase(user, visibleUsers.value);
}

function clear(keepCw = false) {
	recipientsRevision++;
	serverDraft.value = null;
	unavailableRecipientIds.value = [];
	text.value = '';
	if (!keepCw) cw.value = null;
	files.value = [];
	poll.value = null;
	event.value = null;
	quoteId.value = null;
	scheduledAt.value = null;
	scheduledNoteDelete.value = null;
	saveToDraft.value = false;
	disableRightClick.value = false;
	deliveryTargets.value = null;
}

function onKeydown(ev: KeyboardEvent) {
	if (prefer.s.useEnterToSend && !ev.shiftKey) {
		if (ev.key === 'Enter' && canPost.value) post();
	} else {
		if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey) && canPost.value) post();
	}

	if (prefer.s.postFormVisibilityHotkey && !props.updateMode) {
		if (ev.ctrlKey && ev.shiftKey && !targetChannel.value) {
			visibility.value = nextNoteVisibility(visibility.value, postingAccount.value.noteVisibilityLimit ?? 'none', postingAccount.value.isSilenced, replyTargetNote.value?.visibility === 'specified');
		}
		if ((ev.ctrlKey || ev.metaKey) && ev.altKey) localOnly.value = !localOnly.value;
	}

	// justEndedComposition.value is for Safari, which keyDown occurs after compositionend.
	// ev.isComposing is for another browsers.
	if (ev.key === 'Escape' && !justEndedComposition.value && !ev.isComposing) emit('esc');
}

function onKeyup(ev: KeyboardEvent) {
	justEndedComposition.value = false;
}

function onCompositionUpdate(ev: CompositionEvent) {
	imeText.value = ev.data;
}

function onCompositionEnd(ev: CompositionEvent) {
	imeText.value = '';
	justEndedComposition.value = true;
}

const pastedFileName = 'yyyy-MM-dd HH-mm-ss [{{number}}]';

async function onPaste(ev: ClipboardEvent) {
	if (props.mock) return;
	if (!ev.clipboardData) return;

	let pastedFiles: File[] = [];
	for (const { item, i } of Array.from(ev.clipboardData.items, (data, x) => ({ item: data, i: x }))) {
		if (item.kind === 'file') {
			const file = item.getAsFile();
			if (!file) continue;
			const lio = file.name.lastIndexOf('.');
			const ext = lio >= 0 ? file.name.slice(lio) : '';
			const formattedName = `${formatTimeString(new Date(file.lastModified), pastedFileName).replace(/{{number}}/g, `${i + 1}`)}${ext}`;
			const renamedFile = new File([file], formattedName, { type: file.type });
			pastedFiles.push(renamedFile);
		}
	}
	if (pastedFiles.length > 0) {
		ev.preventDefault();
		uploader.addFiles(pastedFiles);
		return;
	}

	const paste = ev.clipboardData.getData('text');
	const isNoteUrl = !renoteTargetNote.value && !quoteId.value && paste.startsWith(url + '/notes/');

	// 引用・ファイル化の確認はどちらも原文 (paste) を自前で入れるので、それ以外の貼り付けで iOS がエンコードした URL を入れないようにする
	if (!isNoteUrl && paste.length <= 1000 && pastePlainTextInsteadOfUriList(ev)) return;

	if (isNoteUrl) {
		ev.preventDefault();

		os.confirm({
			type: 'info',
			text: i18n.ts.quoteQuestion,
		}).then(({ canceled }) => {
			if (canceled) {
				if (textareaEl.value) insertTextAtCursor(textareaEl.value, paste);
				return;
			}

			quoteId.value = paste.substring(url.length).match(/^\/notes\/(.+?)\/?$/)?.[1] ?? null;
		});
	}

	if (paste.length > 1000) {
		ev.preventDefault();
		os.confirm({
			type: 'info',
			text: i18n.ts.attachAsFileQuestion,
		}).then(({ canceled }) => {
			if (canceled) {
				if (textareaEl.value) insertTextAtCursor(textareaEl.value, paste);
				return;
			}

			const fileName = formatTimeString(new Date(), pastedFileName).replace(/{{number}}/g, '0');
			const file = new File([paste], `${fileName}.txt`, { type: 'text/plain' });
			uploader.addFiles([file]);
		});
	}
}

function onDragover(ev: DragEvent) {
	if (!ev.dataTransfer) return;
	if (!ev.dataTransfer.items[0]) return;
	const isFile = ev.dataTransfer.items[0].kind === 'file';
	if (isFile || checkDragDataType(ev, ['driveFiles'])) {
		ev.preventDefault();
		draghover.value = true;
		switch (ev.dataTransfer.effectAllowed) {
			case 'all':
			case 'uninitialized':
			case 'copy':
			case 'copyLink':
			case 'copyMove':
				ev.dataTransfer.dropEffect = 'copy';
				break;
			case 'linkMove':
			case 'move':
				ev.dataTransfer.dropEffect = 'move';
				break;
			default:
				ev.dataTransfer.dropEffect = 'none';
				break;
		}
	}
}

function onDragenter() {
	draghover.value = true;
}

function onDragleave() {
	draghover.value = false;
}

function onDrop(ev: DragEvent): void {
	draghover.value = false;
	if (posting.value) return;

	// ファイルだったら
	if (ev.dataTransfer && ev.dataTransfer.files.length > 0) {
		ev.preventDefault();
		uploader.addFiles(Array.from(ev.dataTransfer.files));
		return;
	}

	//#region ドライブのファイル
	{
		const droppedData = getDragData(ev, 'driveFiles');
		if (droppedData != null) {
			ev.preventDefault();
			if (postAccount.value != null || hasAttachmentsFromAnotherAccount($i.id)) {
				os.alert({ type: 'warning', text: i18n.ts._postForm.attachmentAccountMismatch });
				return;
			}
			attachmentAccountId.value = $i.id;
			files.value.push(...droppedData);
		}
	}
	//#endregion
}

function saveDraft() {
	if (props.instant || props.mock || props.initialNote) return;

	const draftData = JSON.parse(miLocalStorage.getItem('drafts') ?? '{}');

	draftData[draftKey.value] = {
		updatedAt: new Date(),
		data: {
			text: text.value,
			useCw: useCw.value,
			cw: cw.value,
			disableRightClick: disableRightClick.value,
			saveToDraft: saveToDraft.value,
			visibility: visibility.value,
			localOnly: localOnly.value,
			files: files.value,
			attachmentAccountId: attachmentAccountId.value,
			postAccountId: postAccountId.value,
			poll: poll.value,
			event: event.value,
			visibleUserIds: [...new Set([...visibleUsers.value.map(x => x.id), ...unavailableRecipientIds.value])],
			quoteId: quoteId.value,
			reactionAcceptance: reactionAcceptance.value,
			scheduledAt: scheduledAt.value,
			scheduledNoteDelete: scheduledNoteDelete.value,
			deliveryTargets: deliveryTargets.value,
		},
	};

	miLocalStorage.setItem('drafts', JSON.stringify(draftData));
}

function deleteDraft() {
	if (props.initialNote) return;

	const draftData = JSON.parse(miLocalStorage.getItem('drafts') ?? '{}');

	delete draftData[draftKey.value];

	miLocalStorage.setItem('drafts', JSON.stringify(draftData));
}

async function saveServerDraft(accountId: string, token: string | undefined, isActuallyScheduled: boolean) {
	const draft = serverDraft.value;
	const draftId = draft?.accountId === accountId ? draft.id : null;
	const endpoint = draftId == null ? 'notes/drafts/create' : 'notes/drafts/update';
	try {
		await misskeyApi(endpoint, {
			...(draftId == null ? {} : { draftId }),
			text: text.value,
			cw: useCw.value ? cw.value || null : null,
			disableRightClick: disableRightClick.value,
			visibility: visibility.value,
			localOnly: localOnly.value,
			hashtag: hashtags.value,
			fileIds: files.value.map(f => f.id),
			poll: poll.value,
			event: event.value,
			visibleUserIds: visibleUsers.value.map(x => x.id),
			renoteId: renoteTargetNote.value ? renoteTargetNote.value.id : quoteId.value ? quoteId.value : null,
			replyId: replyTargetNote.value ? replyTargetNote.value.id : null,
			channelId: targetChannel.value ? targetChannel.value.id : null,
			reactionAcceptance: reactionAcceptance.value,
			scheduledAt: scheduledAt.value,
			isActuallyScheduled: isActuallyScheduled,
			scheduledDelete: scheduledNoteDelete.value,
			deliveryTargets: deliveryTargets.value,
		}, token);
	} catch (err) {
		void os.apiErrorDialog(endpoint, err as Misskey.api.APIError);
		return;
	}

	if (isActuallyScheduled) os.toast(i18n.ts.createSchedulePost, 'scheduled');
	else os.toast(i18n.ts.noteDrafted, 'drafted');
	clear();
	await nextTick();
	if (!props.instant) deleteDraft();
	emit('posted');
	if (isActuallyScheduled) sound.playMisskeySfx('noteSchedulePost');
}

function isAnnoying(text: string): boolean {
	return text.includes('$[x2') ||
		text.includes('$[x3') ||
		text.includes('$[x4') ||
		text.includes('$[scale') ||
		text.includes('$[position');
}

function getUploadAccount(): UploadAccount | null {
	const token = getAttachmentAccountToken();
	if (token === null) return null;
	const account = postAccount.value ?? $i;
	return { id: account.id, token, maxFileSizeMb: account.policies.maxFileSizeMb, alwaysMarkNsfw: isAlwaysMarkNsfw(account) };
}

async function uploadFiles(account: UploadAccount): Promise<boolean> {
	if (uploader.items.value.length === 0) return true;

	try {
		await uploader.upload(account);
	} catch {
		// uploadFile has already shown the upload error.
		return false;
	}
	return uploader.items.value.length === 0;
}

async function post(ev?: MouseEvent) {
	if (!canPost.value) return;
	const account = getUploadAccount();
	if (account === null) return;

	posting.value = true;
	try {
		await submitPost(account, ev);
	} finally {
		posting.value = false;
	}
}

async function submitPost(account: UploadAccount, ev?: MouseEvent) {
	const { id: accountId, token } = account;
	if (ev) {
		const el = (ev.currentTarget ?? ev.target) as HTMLElement | null;

		if (el && prefer.s.animation) {
			const rect = el.getBoundingClientRect();
			const x = rect.left + (el.offsetWidth / 2);
			const y = rect.top + (el.offsetHeight / 2);
			const { dispose } = os.popup(MkRippleEffect, { x, y }, {
				end: () => dispose(),
			});
		}
	}

	const scheduled = scheduledAt.value != null;
	if (scheduled || saveToDraft.value) {
		if (await uploadFiles(account)) await saveServerDraft(accountId, token, scheduled);
		return;
	}

	if (useCw.value && (cw.value == null || cw.value.trim() === '')) {
		os.alert({
			type: 'error',
			text: i18n.ts.cwNotationRequired,
		});
		return;
	}

	if (prefer.s.showNoAltTextWarning && files.value.some((f) => f.comment == null || f.comment.length === 0)) {
		const confirm = await os.actions({
			type: 'warning',
			title: i18n.ts.showNoAltWarning,
			text: i18n.ts._altWarning.noAltWarning,
			caption: i18n.ts._altWarning.noAltWarningDescription,
			actions: [
				{
					value: 'ok' as const,
					text: i18n.ts.thisPostMayBeAnnoyingIgnore,
				},
				{
					value: 'neverShow' as const,
					text: `${i18n.ts.thisPostMayBeAnnoyingIgnore} (${i18n.ts.neverShow})`,
					danger: true,
				},
				{
					value: 'cancel' as const,
					text: i18n.ts.goBack,
					primary: true,
				},
			],
		});

		if (confirm.canceled) return;
		if (confirm.result === 'cancel') return;

		if (confirm.result === 'neverShow') {
			prefer.commit('showNoAltTextWarning', false);
		}
	}

	if (visibility.value === 'public' && (
		(useCw.value && cw.value != null && cw.value.trim() !== '' && isAnnoying(cw.value)) || // CWが迷惑になる場合
		((!useCw.value || cw.value == null || cw.value.trim() === '') && text.value != null && text.value.trim() !== '' && isAnnoying(text.value)) // CWが無い かつ 本文が迷惑になる場合
	)) {
		const { canceled, result } = await os.actions({
			type: 'warning',
			text: i18n.ts.thisPostMayBeAnnoying,
			actions: [{
				value: 'home',
				text: i18n.ts.thisPostMayBeAnnoyingHome,
				primary: true,
			}, {
				value: 'cancel',
				text: i18n.ts.thisPostMayBeAnnoyingCancel,
			}, {
				value: 'ignore',
				text: i18n.ts.thisPostMayBeAnnoyingIgnore,
			}],
		});

		if (canceled) return;
		if (result === 'cancel') return;
		if (result === 'home') {
			visibility.value = 'home';
		}
	}

	if (!(await uploadFiles(account))) return;

	let postData = {
		text: text.value === '' ? null : text.value,
		fileIds: files.value.length > 0 ? files.value.map(f => f.id) : undefined,
		replyId: replyTargetNote.value ? replyTargetNote.value.id : undefined,
		renoteId: renoteTargetNote.value ? renoteTargetNote.value.id : quoteId.value ? quoteId.value : undefined,
		channelId: targetChannel.value ? targetChannel.value.id : undefined,
		poll: poll.value,
		event: event.value,
		cw: useCw.value ? cw.value ?? '' : null,
		localOnly: props.updateMode ? undefined : localOnly.value,
		// notes/update の visibility はモデレーターによる公開範囲変更専用なので、編集時は送らない
		visibility: props.updateMode ? undefined : visibility.value,
		visibleUserIds: props.updateMode ? undefined : (visibility.value === 'specified' ? visibleUsers.value.map(u => u.id) : undefined),
		reactionAcceptance: reactionAcceptance.value,
		disableRightClick: disableRightClick.value,
		noteId: props.updateMode ? props.initialNote?.id : undefined,
		scheduledDelete: scheduledNoteDelete.value,
		deliveryTargets: props.updateMode ? undefined : deliveryTargets.value,
	};

	if (withHashtags.value && hashtags.value && hashtags.value.trim() !== '') {
		const hashtags_ = hashtags.value.trim().split(' ').map(x => x.startsWith('#') ? x : '#' + x).join(' ');
		if (!postData.text) {
			postData.text = hashtags_;
		} else {
			const postTextLines = postData.text.split('\n');
			if (postTextLines[postTextLines.length - 1].trim() === '') {
				postTextLines[postTextLines.length - 1] += hashtags_;
			} else {
				postTextLines[postTextLines.length - 1] += ' ' + hashtags_;
			}
			postData.text = postTextLines.join('\n');
		}
	}

	// plugin
	const notePostInterruptors = getPluginHandlers('note_post_interruptor');
	if (notePostInterruptors.length > 0) {
		for (const interruptor of notePostInterruptors) {
			try {
				postData = await interruptor.handler(deepClone(postData)) as typeof postData;
			} catch (err) {
				console.error(err);
			}
		}
	}

	const draft = serverDraft.value;
	const draftId = draft?.accountId === accountId ? draft.id : null;

	const request = misskeyApi(props.updateMode ? 'notes/update' : 'notes/create', postData, token).then((res) => {
		if (props.freezeAfterPosted) {
			posted.value = true;
		} else {
			clear(prefer.s.keepCw && useCw.value);
		}

		if (res && typeof res === 'object' && 'createdNote' in res) {
			globalEvents.emit('notePosted', res.createdNote as Misskey.entities.Note);
		}

		nextTick(() => {
			deleteDraft();
			emit('posted');

			if (replyTargetNote.value) os.toast(i18n.ts.replied, 'reply');
			else if (renoteTargetNote.value) os.toast(i18n.ts.quoted, 'quote');
			else if (props.updateMode) os.toast(i18n.ts.noteEdited, 'edited');
			else os.toast(i18n.ts.posted, 'posted');

			if (postData.text && postData.text !== '') {
				const hashtags_ = parseMfmCached(postData.text).map(x => x.type === 'hashtag' && x.props.hashtag).filter(x => x) as string[];
				const history = JSON.parse(miLocalStorage.getItem('hashtags') ?? '[]') as string[];
				miLocalStorage.setItem('hashtags', JSON.stringify(unique(hashtags_.concat(history))));
			}
			postAccount.value = null;

			incNotesCount();
			if (notesCount === 1) {
				claimAchievement('notes1');
			}

			poll.value = null;

			const text = postData.text ?? '';
			const lowerCase = text.toLowerCase();
			if ((lowerCase.includes('love') || lowerCase.includes('❤')) && lowerCase.includes('cherrypick')) {
				claimAchievement('iLoveCherryPick');
			}
			if ([
				'https://youtu.be/Efrlqw8ytg4',
				'https://www.youtube.com/watch?v=Efrlqw8ytg4',
				'https://m.youtube.com/watch?v=Efrlqw8ytg4',

				'https://youtu.be/XVCwzwxdHuA',
				'https://www.youtube.com/watch?v=XVCwzwxdHuA',
				'https://m.youtube.com/watch?v=XVCwzwxdHuA',

				'https://open.spotify.com/track/3Cuj0mZrlLoXx9nydNi7RB',
				'https://open.spotify.com/track/7anfcaNPQWlWCwyCHmZqNy',
				'https://open.spotify.com/track/5Odr16TvEN4my22K9nbH7l',
				'https://open.spotify.com/album/5bOlxyl4igOrp2DwVQxBco',
			].some(url => text.includes(url))) {
				claimAchievement('brainDiver');
			}

			if (renoteTargetNote.value && (renoteTargetNote.value.userId === $i.id) && text.length > 0) {
				claimAchievement('selfQuote');
			}

			const date = new Date();
			const h = date.getHours();
			const m = date.getMinutes();
			const s = date.getSeconds();
			if (h >= 0 && h <= 3) {
				claimAchievement('postedAtLateNight');
			}
			if (m === 0 && s === 0) {
				claimAchievement('postedAt0min0sec');
			}

			if (draftId != null) {
				misskeyApi('notes/drafts/delete', { draftId }, token);
			}
		});
	}).catch(err => {
		os.alert({
			type: 'error',
			text: `${err.message}\n${(err as any).id}`,
		});
	});
	if (textareaEl.value) textareaEl.value.style.height = '35px';
	if (props.updateMode) sound.playMisskeySfx('noteEdited');
	showForm.value = false;
	haptic();
	await request;
}

function cancel() {
	emit('cancel');
}

function insertMention() {
	if (posting.value) return;
	selectPostUser({ localOnly: localOnly.value, includeSelf: true })?.then(user => {
		if (!user) return;
		if (textareaEl.value) insertTextAtCursor(textareaEl.value, '@' + Misskey.acct.toString(user) + ' ');
	});
}

async function insertEmoji(ev: MouseEvent) {
	textAreaReadOnly.value = true;
	const target = ev.currentTarget ?? ev.target;
	if (target == null) return;

	// emojiPickerはダイアログが閉じずにtextareaとやりとりするので、
	// focustrapをかけているとinsertTextAtCursorが効かない
	// そのため、投稿フォームのテキストに直接注入する
	// See: https://github.com/misskey-dev/misskey/pull/14282
	//      https://github.com/misskey-dev/misskey/issues/14274

	let pos = textareaEl.value?.selectionStart ?? 0;
	let posEnd = textareaEl.value?.selectionEnd ?? text.value.length;
	emojiPicker.show(
		target as HTMLElement,
		emoji => {
			const textBefore = text.value.substring(0, pos);
			const textAfter = text.value.substring(posEnd);
			text.value = textBefore + emoji + textAfter;
			pos += emoji.length;
			posEnd += emoji.length;
		},
		() => {
			textAreaReadOnly.value = false;
			nextTick(() => focus());
		},
	);
}

async function insertMfmFunction(ev: PointerEvent) {
	if (textareaEl.value == null) return;
	let pos = textareaEl.value.selectionStart ?? 0;
	let posEnd = textareaEl.value.selectionEnd ?? text.value.length;
	mfmFunctionPicker(
		ev.currentTarget ?? ev.target,
		(tag) => {
			const inserted = insertMfmTag(text.value, pos, posEnd, tag);
			text.value = inserted.text;
			pos = inserted.start;
			posEnd = inserted.end;
		},
		() => {
			nextTick(() => {
				if (textareaEl.value) {
					textareaEl.value.focus();
					textareaEl.value.setSelectionRange(pos, posEnd);
				}
			});
		},
	);
}

function showActions(ev: MouseEvent) {
	os.popupMenu(postFormActions.map(action => ({
		text: action.title,
		action: () => {
			action.handler({
				text: text.value,
				cw: cw.value,
			}, (key, value) => {
				if (typeof key !== 'string' || typeof value !== 'string') return;
				if (key === 'text') { text.value = value; }
				if (key === 'cw') { useCw.value = value !== null; cw.value = value; }
			});
		},
	})), ev.currentTarget ?? ev.target);
}

async function openMfmCheatSheet() {
	const { dispose } = os.popup(defineAsyncComponent(() => import('@/components/MkMfmCheatSheetDialog.vue')), {}, {
		closed: () => {
			dispose();
		},
	});
}

async function openAccountMenu(ev: MouseEvent) {
	if (props.mock || posting.value) return;

	function showDraftsDialog(scheduled: boolean) {
		if (posting.value || uploader.uploading.value) return;
		const account = postAccount.value ?? $i;
		const token = getPostAccountToken(postAccount.value?.id);
		if (token === null) return;

		const { dispose } = os.popup(defineAsyncComponent(() => import('@/components/MkNoteDraftsDialog.vue')), {
			scheduled,
			token,
			noteDraftLimit: account.policies.noteDraftLimit,
		}, {
			restore: async (draft: Misskey.entities.NoteDraft) => {
				if (posting.value || uploader.uploading.value || postAccountId.value !== account.id) return;
				const revision = ++recipientsRevision;
				posting.value = true;
				const { recipients, unavailableIds } = await loadDraftRecipients(draft.visibleUserIds ?? [], token).finally(() => {
					posting.value = false;
				});
				if (revision !== recipientsRevision) return;

				draftRestoreVersion.value++;
				targetChannel.value = draft.channel ?? null;
				text.value = draft.text ?? '';
				useCw.value = draft.cw != null;
				cw.value = draft.cw ?? null;
				disableRightClick.value = draft.disableRightClick ?? false;
				visibility.value = draft.visibility;
				localOnly.value = draft.localOnly ?? false;
				files.value = draft.files ?? [];
				attachmentAccountId.value = account.id;
				uploader.reset();
				visibleUsers.value = recipients;
				unavailableRecipientIds.value = unavailableIds;
				hashtags.value = draft.hashtag ?? '';
				if (draft.hashtag) withHashtags.value = true;
				scheduledNoteDelete.value = draft.deleteAt ? {
					deleteAt: new Date(draft.deleteAt).getTime(),
					deleteAfter: null,
				} : null;
				poll.value = draft.poll ? {
					choices: draft.poll.choices,
					multiple: draft.poll.multiple,
					expiresAt: draft.poll.expiresAt ? new Date(draft.poll.expiresAt).getTime() : null,
					expiredAfter: draft.poll.expiredAfter ?? null,
				} : null;
				event.value = draft.event ? {
					title: draft.event.title,
					start: typeof draft.event.start === 'string' ? new Date(draft.event.start).getTime() : draft.event.start,
					end: typeof draft.event.end === 'string' ? new Date(draft.event.end).getTime() : draft.event.end,
					metadata: draft.event.metadata,
				} : null;
				quoteId.value = draft.renoteId ?? null;
				renoteTargetNote.value = draft.renote;
				replyTargetNote.value = draft.reply;
				reactionAcceptance.value = draft.reactionAcceptance;
				scheduledAt.value = draft.scheduledAt ?? null;
				deliveryTargets.value = draft.deliveryTargets ? { mode: draft.deliveryTargets.mode, hosts: draft.deliveryTargets.hosts ?? [] } : null;

				serverDraft.value = { id: draft.id, accountId: account.id };
			},
			cancel: () => {

			},
			closed: () => {
				dispose();
			},
		});
	}

	const items = await getAccountMenu({
		withExtraOperation: false,
		includeCurrentAccount: true,
		active: postAccount.value != null ? postAccount.value.id : $i.id,
		onChoose: (account) => {
			if (posting.value || uploader.uploading.value || account.id === postAccountId.value) return;
			if (hasAttachmentsFromAnotherAccount(account.id)) {
				void os.alert({ type: 'warning', text: i18n.ts._postForm.detachFilesToChangeAccount });
				return;
			}
			recipientsRevision++;
			postAccount.value = account.id === $i.id ? null : account;
			if (text.value || files.value.length > 0 || poll.value || event.value) saveDraft();
		},
	});

	os.popupMenu([{
		type: 'button',
		text: i18n.ts._drafts.listDrafts,
		icon: 'ti ti-cloud-download',
		action: () => {
			showDraftsDialog(false);
		},
	}, {
		type: 'button',
		text: i18n.ts._drafts.listScheduledNotes,
		icon: 'ti ti-clock-down',
		action: () => {
			showDraftsDialog(true);
		},
	}, { type: 'divider' }, ...items], (ev.currentTarget ?? ev.target ?? undefined) as HTMLElement | undefined);
}

function showPerUploadItemMenu(item: UploaderItem, ev: PointerEvent) {
	const menu = uploader.getMenu(item, getUploadAccount);
	os.popupMenu(menu, ev.currentTarget ?? ev.target);
}

function showPerUploadItemMenuViaContextmenu(item: UploaderItem, ev: PointerEvent) {
	const menu = uploader.getMenu(item, getUploadAccount);
	os.contextMenu(menu, ev);
}

async function schedule() {
	const { canceled, result } = await os.inputDatetime({
		title: i18n.ts.schedulePost,
	});
	if (canceled) return;
	if (result.getTime() <= Date.now()) return;

	scheduledAt.value = result.getTime();
}

function cancelSchedule() {
	scheduledAt.value = null;
}

function showTour() {
	const visibilityElement = visibilityButton.value;
	if (textareaEl.value == null ||
		footerEl.value == null ||
		accountMenuEl.value == null ||
		otherSettingsButton.value == null ||
		submitButtonEl.value == null) {
		return;
	}

	startTour([{
		element: textareaEl.value,
		title: i18n.ts._postForm._howToUse.content_title,
		description: i18n.ts._postForm._howToUse.content_description,
	}, {
		element: footerEl.value,
		title: i18n.ts._postForm._howToUse.toolbar_title,
		description: i18n.ts._postForm._howToUse.toolbar_description,
	}, {
		element: accountMenuEl.value,
		title: i18n.ts._postForm._howToUse.account_title,
		description: i18n.ts._postForm._howToUse.account_description,
	}, ...(visibilityElement != null ? [{
		element: visibilityElement,
		title: i18n.ts._postForm._howToUse.visibility_title,
		description: i18n.ts._postForm._howToUse.visibility_description,
	}] : []), {
		element: otherSettingsButton.value,
		title: i18n.ts._postForm._howToUse.menu_title,
		description: i18n.ts._postForm._howToUse.menu_description,
	}, {
		element: submitButtonEl.value,
		title: i18n.ts._postForm._howToUse.submit_title,
		description: i18n.ts._postForm._howToUse.submit_description,
	}]).then(() => {
		closeTip('postForm');
	});
}

function toggleScheduledNoteDelete() {
	if (scheduledNoteDelete.value) {
		scheduledNoteDelete.value = null;
	} else {
		scheduledNoteDelete.value = {
			deleteAt: null,
			deleteAfter: null,
		};
	}
}

function cancelScheduleDelete() {
	scheduledNoteDelete.value = null;
}

function showPostMenu(ev: MouseEvent) {
	const menuItems: MenuItem[] = [];

	if ((postAccount.value ?? $i).policies.noteDraftLimit > 0) {
		menuItems.push({
			type: 'switch',
			text: i18n.ts._drafts.saveToDraft,
			icon: 'ti ti-pencil-minus',
			ref: saveToDraft,
		});
	}

	menuItems.push({ type: 'divider' }, {
		type: 'switch',
		text: i18n.ts.disableRightClick,
		icon: 'ti ti-mouse-off',
		ref: disableRightClick,
		disabled: files.value.length < 1,
	});

	os.popupMenu(menuItems, ev.currentTarget ?? ev.target);
}

function formClick() {
	if ($i) showForm.value = true;

	if (text.value === '' && props.reply && (props.reply.user.username !== $i.username || (props.reply.user.host != null && props.reply.user.host !== host))) {
		text.value = `@${props.reply.user.username}${props.reply.user.host != null ? '@' + toASCII(props.reply.user.host) : ''} `;
	}

	if (props.reply && props.reply.text != null) {
		const ast = parseMfmCached(props.reply.text);
		const otherHost = props.reply.user.host;

		for (const x of extractMentions(ast)) {
			const mention = x.host ?
				`@${x.username}@${toASCII(x.host)}` :
				(otherHost == null || otherHost === host) ?
					`@${x.username}` :
					`@${x.username}@${toASCII(otherHost)}`;

			// 自分は除外
			if ($i.username === x.username && (x.host == null || x.host === host)) continue;

			// 重複は除外
			if (text.value.includes(`${mention} `)) continue;

			text.value += `${mention} `;
		}
	}
}

function toggleDeliveryTargets() {
	if (deliveryTargets.value) {
		deliveryTargets.value = null;
	} else {
		deliveryTargets.value = {
			mode: 'include',
			hosts: [],
		};
	}
}

onMounted(() => {
	if (props.autofocus) {
		focus();

		nextTick(() => {
			focus();
		});
	}

	if (textareaEl.value) autosize(textareaEl.value);

	// TODO: detach when unmount
	if (textareaEl.value) new Autocomplete(textareaEl.value, text);
	if (cwInputEl.value) new Autocomplete(cwInputEl.value, cw);
	if (hashtagsInputEl.value) new Autocomplete(hashtagsInputEl.value, hashtags);

	nextTick(async () => {
		// 書きかけの投稿を復元
		if (!props.initialNote && !props.instant && !props.mention && !props.specified && !props.mock) {
			const draft = JSON.parse(miLocalStorage.getItem('drafts') ?? '{}')[draftKey.value] as StoredDrafts[string] | undefined;
			if (draft != null) {
				const restoredFiles = (draft.data.files ?? []).filter(Boolean);
				const attachmentOwner = draft.data.attachmentAccountId ?? $i.id;
				const storedAccountId = restoredFiles.length > 0 ? attachmentOwner : (draft.data.postAccountId ?? $i.id);
				const revision = ++recipientsRevision;
				let recipients: Awaited<ReturnType<typeof loadDraftRecipients>> | undefined;
				posting.value = true;
				try {
					if (storedAccountId !== $i.id) {
						const account = await getStoredPostAccount(storedAccountId);
						if (revision !== recipientsRevision) return;
						postAccount.value = account;
					}
					if (draft.data.visibleUserIds?.length) {
						const token = getPostAccountToken(postAccount.value?.id);
						if (postAccountId.value === storedAccountId && token !== null) {
							recipients = await loadDraftRecipients(draft.data.visibleUserIds, token);
						}
					}
				} finally {
					posting.value = false;
				}
				if (revision !== recipientsRevision) return;

				text.value = draft.data.text;
				useCw.value = draft.data.useCw;
				cw.value = draft.data.cw;
				disableRightClick.value = draft.data.disableRightClick ?? false;
				saveToDraft.value = draft.data.saveToDraft ?? false;
				visibility.value = draft.data.visibility;
				localOnly.value = draft.data.localOnly;
				files.value = restoredFiles;
				attachmentAccountId.value = attachmentOwner;
				if (draft.data.visibleUserIds?.length) {
					visibleUsers.value = recipients?.recipients ?? [];
					unavailableRecipientIds.value = recipients?.unavailableIds ?? draft.data.visibleUserIds;
				}
				if (draft.data.poll) {
					poll.value = draft.data.poll;
				}
				if (draft.data.event) {
					event.value = draft.data.event;
				}
				quoteId.value = draft.data.quoteId;
				reactionAcceptance.value = draft.data.reactionAcceptance;
				scheduledAt.value = draft.data.scheduledAt ?? null;
				scheduledNoteDelete.value = draft.data.scheduledNoteDelete ?? null;
				deliveryTargets.value = draft.data.deliveryTargets ?? null;
			}
		}

		// 削除して編集
		if (props.initialNote) {
			const init = props.initialNote;
			text.value = init.text ? init.text : '';
			useCw.value = init.cw != null;
			cw.value = init.cw ?? null;
			visibility.value = init.visibility;
			localOnly.value = init.localOnly ?? false;
			files.value = init.files ?? [];
			attachmentAccountId.value = init.userId;
			if (init.poll) {
				poll.value = {
					choices: init.poll.choices.map(x => x.text),
					multiple: init.poll.multiple,
					expiresAt: init.poll.expiresAt ? (new Date(init.poll.expiresAt)).getTime() : null,
					expiredAfter: null,
				};
			}
			if (init.event) {
				const startValue = typeof init.event.start === 'string'
					? (new Date(init.event.start)).getTime()
					: init.event.start;
				const endValue = typeof init.event.end === 'string'
					? (new Date(init.event.end)).getTime()
					: init.event.end;
				event.value = {
					title: init.event.title,
					start: startValue,
					end: endValue,
					metadata: init.event.metadata,
				};
			}
			if (init.visibleUserIds) {
				const revision = recipientsRevision;
				misskeyApi('users/show', { userIds: init.visibleUserIds }).then(users => {
					if (recipientsRevision !== revision) return;
					users.forEach(u => pushVisibleUser(u));
				});
			}
			quoteId.value = renoteTargetNote.value ? renoteTargetNote.value.id : null;
			reactionAcceptance.value = init.reactionAcceptance;
			disableRightClick.value = init.disableRightClick != null;
			saveToDraft.value = false;
			if (init.deleteAt) {
				scheduledNoteDelete.value = {
					deleteAt: init.deleteAt ? (new Date(init.deleteAt)).getTime() : null,
					deleteAfter: null,
				};
			}
			deliveryTargets.value = init.deliveryTargets ? { mode: init.deliveryTargets.mode, hosts: init.deliveryTargets.hosts ?? [] } : null;
		}

		nextTick(() => watchForDraft());
	});
});

async function canClose() {
	if (!uploader.allItemsUploaded.value) {
		const { canceled } = await os.confirm({
			type: 'question',
			text: i18n.ts._postForm.quitInspiteOfThereAreUnuploadedFilesConfirm,
			okText: i18n.ts.yes,
			cancelText: i18n.ts.no,
		});
		if (canceled) return false;
	}

	return true;
}

defineExpose({
	clear,
	abortUploader: () => uploader.abortAll(),
	canClose,
});
</script>

<style lang="scss" module>
.transition_header_enterActive,
.transition_footer_enterActive {
  opacity: 1;
  transform: translateY(0);
  transition: transform 850ms cubic-bezier(0.23, 1, 0.32, 1), opacity 850ms cubic-bezier(0.23, 1, 0.32, 1);
}

.transition_header_enterFrom {
  opacity: 0;
  transform: translateY(20px);
}

.transition_footer_enterFrom {
  opacity: 0;
  transform: translateY(-20px);
}

.root {
	position: relative;
	container-type: inline-size;
}

//#region header
.header {
	z-index: 1000;
	min-height: 50px;
	display: flex;
	flex-wrap: nowrap;
	gap: 4px;
	padding: 8px 12px;
}

.headerLeft {
	display: flex;
	flex: 1;
	flex-wrap: nowrap;
	align-items: center;
	gap: 6px;
	padding-left: 12px;
}

.cancel {
	padding: 8px;
}

.account {
}

.avatar {
	display: block;
	width: 28px;
	height: 28px;
	margin: auto 0;
	object-fit: cover;
	border-radius: 100%;

	&.square {
		border-radius: 20%;
	}
}

.headerRight {
	display: flex;
	min-height: 48px;
	font-size: 0.9em;
	flex-wrap: nowrap;
	align-items: center;
	margin-left: auto;
	gap: 4px;
	overflow: clip;
	padding-left: 4px;
}

.submit {
	display: flex;
	margin: 12px 12px 12px 6px;
	vertical-align: bottom;
}

.submitButton {
	&:focus-visible {
		outline: none;

		> .submitInner {
			outline: 2px solid var(--MI_THEME-fgOnAccent);
			outline-offset: -4px;
		}
	}

	&:disabled {
		opacity: 0.7;
	}

	&.posting {
		cursor: wait;
	}

	&:not(:disabled):hover {
		> .submitInner, .submitInnerMenu {
			// background: linear-gradient(90deg, hsl(from var(--MI_THEME-accent) h s calc(l + 5)), hsl(from var(--MI_THEME-accent) h s calc(l + 5)));
			background: hsl(from var(--MI_THEME-accent) h s calc(l + 5));
		}
	}

	&:not(:disabled):active {
		> .submitInner, .submitInnerMenu {
			// background: linear-gradient(90deg, hsl(from var(--MI_THEME-accent) h s calc(l + 5)), hsl(from var(--MI_THEME-accent) h s calc(l + 5)));
			background: hsl(from var(--MI_THEME-accent) h s calc(l + 5));
		}
	}
}

.colorBar {
	position: absolute;
	top: 0px;
	left: 12px;
	width: 5px;
	height: 100% ;
	border-radius: 999px;
	pointer-events: none;
}

.submitInner, .submitInnerMenu {
	padding: 0 12px;
	line-height: 34px;
	font-weight: bold;
	border-radius: 6px 0 0 6px;
	min-width: 90px;
	box-sizing: border-box;
	color: var(--MI_THEME-fgOnAccent);
	// background: linear-gradient(90deg, var(--MI_THEME-buttonGradateA), var(--MI_THEME-buttonGradateB));
	background: var(--MI_THEME-accent);
}

.submitInnerMenu {
	padding: initial;
	border-radius: 0 6px 6px 0;
	min-width: 0;
}

.headerRightItem {
	margin: 0;
	padding: 8px;
	border-radius: 6px;

	&:hover {
		background: light-dark(rgba(0, 0, 0, 0.05), rgba(255, 255, 255, 0.05));
	}

	&:disabled {
		background: none;
	}

	&.danger {
		color: #ff2a2a;
	}
}

.headerRightButtonText {
	padding-left: 6px;
}

.visibility {
	overflow: clip;
	text-overflow: ellipsis;
	white-space: nowrap;
	max-width: 210px;

	&:enabled {
		> .headerRightButtonText {
			opacity: 0.8;
		}
	}
}
//#endregion

.cwSwapButton {
	margin-left: 8px;
	padding: 8px;
	border-radius: 6px;
	&:hover {
		background: var(--X4);
	}
}

.preview {
	padding: 16px 20px;
	// min-height: 75px;
	max-height: 150px;
	overflow: auto;
	background-size: auto auto;
}

html[data-color-scheme=dark] .preview {
	background-image: repeating-linear-gradient(135deg, transparent, transparent 5px, #0004 5px, #0004 10px);
}

html[data-color-scheme=light] .preview {
	background-image: repeating-linear-gradient(135deg, transparent, transparent 5px, #00000005 5px, #00000005 10px);
}

.targetNote {
	padding: 0 30px 16px 30px;
}

.withQuote {
	display: flex;
	align-items: center;
	gap: .2em;
	margin-inline: 30px;
	margin-bottom: 12px;
	color: var(--MI_THEME-accent);

	i {
		display: flex;
	}

	button {
		display: flex;
		padding: 0;
	}
}

.toSpecified {
	padding: 6px 30px;
	margin-bottom: 8px;
	overflow: auto;
	white-space: nowrap;
}

.visibleUsers {
	display: inline;
	top: -1px;
	font-size: 14px;
}

.visibleUser {
	margin-right: 14px;
	padding: 8px 0 8px 8px;
	border-radius: 8px;
	background: light-dark(rgba(0, 0, 0, 0.1), rgba(255, 255, 255, 0.1));
}

.hasNotSpecifiedMentions {
	margin: 0 20px 16px 20px;
}

.scheduledAt {
	margin: 0 20px 16px 20px;
}

.showHowToUse {
	margin: 0 20px 16px 20px;
}

.cw,
.hashtags,
.text {
	display: block;
	box-sizing: border-box;
	padding: 0 30px;
	margin: 0;
	width: 100%;
	font-size: 110%;
	border: none;
	border-radius: 0;
	background: transparent;
	color: var(--MI_THEME-fg);
	font-family: inherit;

	&:focus {
		outline: none;
	}

	&:disabled {
		opacity: 0.5;
	}
}

.cwOuter {
	display: flex;
	width: 100%;
	position: relative;
}

.cw {
	z-index: 1;
	padding-bottom: 8px;
	border-bottom: solid 0.5px var(--MI_THEME-divider);
}

.cwTextCount {
	position: absolute;
	top: 0;
	right: 2px;
	padding: 2px 6px;
	font-size: .9em;
	color: var(--MI_THEME-warn);
	border-radius: 6px;
	max-width: 100%;
	min-width: 1.6em;
	text-align: center;

	&.cwTextOver {
		color: #ff2a2a;
	}
}

.hashtags {
	z-index: 1;
	padding-top: 8px;
	padding-bottom: 8px;
	border-top: solid 0.5px var(--MI_THEME-divider);
}

.textOuter {
	width: 100%;
	position: relative;

	&.withCw {
		padding-top: 8px;
	}

  &.showForm {
    margin: 20px 0;
		height: 20px;
  }
}

.text {
	max-width: 100%;
	min-width: 100%;
	width: 100%;
	min-height: 35px;
	max-height: 500px;
	field-sizing: content;
	resize: none;
}

.textCount {
	position: absolute;
	top: 0;
	right: 2px;
	padding: 4px 6px;
	font-size: .9em;
	color: var(--MI_THEME-warn);
	border-radius: 6px;
	min-width: 1.6em;
	text-align: center;

	&.textOver {
		color: #ff2a2a;
	}
}

.footer {
	display: flex;
	padding: 0 16px 16px 16px;
	font-size: 1em;
}

.footerLeft {
	flex: 1;
	display: grid;
	grid-auto-flow: column;
	grid-template-columns: repeat(auto-fill, minmax(42px, 1fr));
	grid-auto-rows: 40px;
	overflow: scroll;
	max-width: 85%;
	-ms-overflow-style: none;
	scrollbar-width: none;

	.scroll::-webkit-scrollbar {
		display: none;
	}
}

.footerRight {
	flex: 0;
	margin-left: auto;
	display: grid;
	grid-auto-flow: row;
	grid-template-columns: repeat(auto-fill, minmax(42px, 1fr));
	grid-auto-rows: 40px;
	direction: rtl;
}

.footerButton {
	display: inline-block;
	padding: 0;
	margin: 0;
	font-size: 1em;
	width: auto;
	height: 100%;
	border-radius: 6px;

	&:hover {
		background: light-dark(rgba(0, 0, 0, 0.05), rgba(255, 255, 255, 0.05));
	}

	&.footerButtonActive {
		color: var(--MI_THEME-accent);
	}
}

.previewButtonActive {
	color: var(--MI_THEME-accent);
}

@container (max-width: 500px) {
	.header {
		padding: 4px;
	}

	.headerRight {
		font-size: .9em;
	}

	.headerRightButtonText {
		display: none;
	}

	.visibility {
		overflow: initial;
	}

	.submit {
		margin: 8px 8px 8px 4px;
	}

	.toSpecified {
		padding: 6px 22px;
	}

	.preview {
		padding: 16px 14px;
	}

	.withQuote {
		margin-inline: 22px;
	}

	// .cw,
	// .hashtags,
	// .text {
	// padding: 0 16px;
	// }

	.cw {
		padding: 0 22px 8px;
	}

	.hashtags {
		padding: 8px 22px;
	}

	.text {
		min-height: 50px;
		padding: 0 22px;
	}

	.footer {
		padding: 0 8px 8px 8px;
	}

	.footerLeft {
		grid-template-columns: repeat(auto-fill, minmax(34px, 1fr));
		padding-left: 2px;
	}

	.footerRight {
		grid-template-columns: repeat(auto-fill, minmax(38px, 1fr));
	}
}

@container (max-width: 350px) {
	.footer {
		font-size: 0.9em;
	}

	.headerRight {
		gap: 0;
	}
}
</style>
