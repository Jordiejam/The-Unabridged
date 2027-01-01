<script setup lang="ts">
import { computed } from 'vue'
import { PRODUCT_IDENTITY } from '@bookorbit/types'
import BrandMark from '@/components/BrandMark.vue'

const props = withDefaults(defineProps<{ height?: number }>(), { height: 16 })

const markSize = computed(() => Math.round(props.height * 1.18))
const lockupStyle = computed(() => ({ gap: `${Math.round(props.height * 0.42)}px` }))
const wordStyle = computed(() => ({
  fontFamily: 'var(--brand-font-serif)',
  fontSize: `${Math.round(props.height * 1.02)}px`,
}))
</script>

<template>
  <span class="inline-flex items-center whitespace-nowrap leading-none text-current select-none" :style="lockupStyle" aria-hidden="true">
    <BrandMark :size="markSize" class="shrink-0" />
    <span class="font-semibold tracking-[-0.025em]" :style="wordStyle">{{ PRODUCT_IDENTITY.name }}</span>
  </span>
</template>
