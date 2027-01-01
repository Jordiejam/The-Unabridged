<script setup lang="ts">
import { BRAND_MARK } from '@/lib/brand-mark'

withDefaults(defineProps<{ size?: number }>(), { size: 24 })
</script>

<template>
  <svg xmlns="http://www.w3.org/2000/svg" :width="size" :height="size" :viewBox="BRAND_MARK.viewBox" aria-hidden="true">
    <path v-for="page in BRAND_MARK.pages" :key="page" :d="page" class="fill-current" />
    <path :d="BRAND_MARK.spine" class="fill-primary" />
  </svg>
</template>
