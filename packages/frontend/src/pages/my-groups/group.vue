<!--
SPDX-FileCopyrightText: syuilo and misskey-project & noridev and cherrypick-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<PageWithHeader :actions="group && $i && $i.id === group.ownerId ? headerActions : null" :tabs="headerTabs">
	<div class="_spacer" style="--MI_SPACER-w: 700px;">
		<div>
			<transition :name="prefer.s.animation ? 'zoom' : ''" mode="out-in">
				<div v-if="group" class="_gaps_s">
					<div style="margin-top: var(--MI-margin);">{{ i18n.ts.members }}</div>
					<div :class="$style.content">
						<div :class="$style.users">
							<div v-for="user in users" :key="user.id" :class="$style.user" class="_panel">
								<MkAvatar :user="user" :class="$style.avatar" link preview/>
								<div :class="$style.body">
									<MkA v-user-preview="user.id" :class="$style.username" :to="userPage(user)">
										<MkUserName :user="user" :class="$style.name"/>
									</MkA>
									<MkAcct :user="user" :class="$style.acct"/>
								</div>
								<div v-if="user.id === group.ownerId" v-tooltip="i18n.ts._group.leader" style="color: var(--MI_THEME-badge);"><i class="ti ti-crown"></i></div>
								<div v-else-if="group && $i && $i.id === group.ownerId">
									<button v-tooltip="i18n.ts._group.banish" class="_button" @click="removeUser(user)"><i class="ti ti-x"></i></button>
								</div>
							</div>
						</div>
					</div>
				</div>
			</transition>
		</div>
	</div>
</PageWithHeader>
</template>

<script lang="ts" setup>
import { computed, ref, useTemplateRef, watch } from 'vue';
import * as Misskey from 'cherrypick-js';
import * as os from '@/os.js';
import { $i } from '@/i.js';
import { mainRouter } from '@/router.js';
import { definePage } from '@/page.js';
import { i18n } from '@/i18n.js';
import { mfmPlain } from '@/utility/mfm-plain.js';
import { prefer } from '@/preferences.js';
import { userPage } from '@@/js/user.js';
import { misskeyApi } from '@/utility/misskey-api.js';
import { fetchUsersByIds } from '@/utility/fetch-users-by-ids.js';

const props = defineProps<{
	groupId: string;
}>();

const group = ref<Misskey.Endpoints['users/groups/show']['res'] | null>(null);
const users = ref<Misskey.entities.UserDetailed[]>([]);

function fetchGroup() {
	misskeyApi('users/groups/show', {
		groupId: props.groupId,
	}).then(_group => {
		group.value = _group;
		fetchUsersByIds(_group.userIds ?? []).then(_users => {
			users.value = _users;
		});
	});
}

function invite() {
	if (!group.value) return;
	const groupId = group.value.id;
	os.selectUser({ includeSelf: false, localOnly: true }).then(user => {
		os.apiWithDialog('users/groups/invite', {
			groupId,
			userId: user.id,
		});
	});
}

async function removeUser(user: Misskey.entities.User) {
	if (!group.value) return;
	const currentGroup = group.value;
	const { canceled } = await os.confirm({
		type: 'warning',
		text: i18n.tsx._group.banishConfirm({ name: mfmPlain(user.name || user.username), group: mfmPlain(currentGroup.name) }),
	});
	if (canceled) return;

	os.apiWithDialog('users/groups/pull', {
		groupId: currentGroup.id,
		userId: user.id,
	}).then(() => {
		users.value = users.value.filter(x => x.id !== user.id);
	});
}

async function renameGroup() {
	if (!group.value) return;
	const currentGroup = group.value;
	const { canceled, result: name } = await os.inputText({
		title: i18n.ts.groupName,
		default: currentGroup.name,
	});
	if (canceled) return;

	await os.apiWithDialog('users/groups/update', {
		groupId: currentGroup.id,
		name: name,
	});

	currentGroup.name = name;
}

function transfer() {
	if (!group.value) return;
	const groupId = group.value.id;
	os.selectUser({ includeSelf: false, localOnly: true }).then(user => {
		os.apiWithDialog('users/groups/transfer', {
			groupId,
			userId: user.id,
		});
	});
}

async function deleteGroup() {
	if (!group.value) return;
	const currentGroup = group.value;
	const { canceled } = await os.confirm({
		type: 'warning',
		text: i18n.tsx.removeAreYouSure({ x: mfmPlain(currentGroup.name) }),
	});
	if (canceled) return;

	await os.apiWithDialog('users/groups/delete', {
		groupId: currentGroup.id,
	});
	mainRouter.push('/my/groups');
}

watch(() => props.groupId, fetchGroup, { immediate: true });

const headerActions = computed(() => [{
	icon: 'ti ti-plus',
	text: i18n.ts.invite,
	handler: () => {
		invite();
	},
}, {
	icon: 'ti ti-edit',
	text: i18n.ts.rename,
	handler: () => {
		renameGroup();
	},
}, {
	icon: 'ti ti-arrows-exchange',
	text: i18n.ts.transfer,
	handler: () => {
		transfer();
	},
}, {
	icon: 'ti ti-trash',
	text: i18n.ts.delete,
	handler: () => {
		deleteGroup();
	},
}]);

const headerTabs = computed(() => []);

definePage(() => group.value ? {
	title: group.value.name,
	icon: 'ti ti-briefcase',
} : {
	title: '',
	icon: '',
});

</script>

<style lang="scss" module>
.content {
	display: flex;
	flex-wrap: wrap;
	gap: var(--MI-margin);
}

.users {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(270px, 1fr));
	grid-gap: 12px;
	width: 100%;
}

.user {
	display: flex;
	align-items: center;
	padding: 16px;
}

.avatar {
	width: 50px;
	height: 50px;
}

.body {
	flex: 1;
	padding: 8px;
	width: 100%;
	white-space: nowrap;
	overflow: hidden;
}

.username {
	font-weight: bold;
	text-decoration: none;

	&:hover {
		color: var(--MI_THEME-renoteHover);
		text-decoration: none;
	}
}

.name {
	display: block;
	font-weight: bold;
}

.acct {
	opacity: 0.5;
}
</style>
