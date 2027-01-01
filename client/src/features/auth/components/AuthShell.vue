<script setup lang="ts">
import { PRODUCT_IDENTITY } from '@bookorbit/types'
import BrandWordmark from '@/components/BrandWordmark.vue'
import PublicLegalNotices from '@/components/legal/PublicLegalNotices.vue'
import AuthAppearanceToolbar from './AuthAppearanceToolbar.vue'

withDefaults(defineProps<{ heading: string; description?: string; wide?: boolean }>(), { description: undefined, wide: false })
</script>

<template>
  <div class="relative isolate flex min-h-svh flex-col items-center justify-between bg-(--auth-sky) px-5 py-8 sm:px-8 sm:py-12">
    <AuthAppearanceToolbar />

    <section class="my-auto w-full py-6" :class="wide ? 'max-w-[26rem]' : 'max-w-[22.5rem]'" aria-labelledby="auth-heading">
      <p class="mb-8 text-foreground">
        <span class="sr-only">{{ PRODUCT_IDENTITY.name }}</span>
        <BrandWordmark :height="26" />
      </p>
      <header class="mb-6">
        <h1 id="auth-heading" class="font-serif text-[1.5rem]/8 font-semibold tracking-[-0.01em] text-foreground">
          {{ heading }}
        </h1>
        <p v-if="description" class="mt-1 text-sm text-muted-foreground">{{ description }}</p>
      </header>

      <slot />
    </section>

    <div class="mt-8 flex"><PublicLegalNotices /></div>
  </div>
</template>
