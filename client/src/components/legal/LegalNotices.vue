<script setup lang="ts">
import { ExternalLink, X } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { PRODUCT_IDENTITY } from '@bookorbit/types'
import { DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui'
import { useLegalNotices } from './useLegalNotices'

const { t } = useI18n()
const { open, closeLegalNotices, handleOpenChange } = useLegalNotices()
</script>

<template>
  <DialogRoot :open="open" @update:open="handleOpenChange">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-50 bg-scrim" />
      <DialogContent
        aria-modal="true"
        class="fixed left-1/2 top-1/2 z-50 max-h-[calc(100svh-2rem)] w-[calc(100%-2rem)] max-w-xl -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-border bg-card p-6 shadow-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <div class="flex items-start justify-between gap-4">
          <DialogTitle class="text-lg font-semibold text-foreground">
            {{ t('components.legalNotices.titleFor', { name: PRODUCT_IDENTITY.name }) }}
          </DialogTitle>
          <DialogDescription class="sr-only">
            {{ t('components.legalNotices.descriptionFor', { name: PRODUCT_IDENTITY.name }) }}
          </DialogDescription>
          <button
            type="button"
            class="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-foreground outline-hidden hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
            :aria-label="t('common.close')"
            @click="closeLegalNotices"
          >
            <X :size="16" aria-hidden="true" />
          </button>
        </div>

        <div class="mt-5 space-y-4 text-sm">
          <div class="rounded-md border border-border bg-muted px-3.5 py-2.5 text-foreground">
            <p class="font-medium">{{ t('components.legalNotices.modifiedNotice') }}</p>
            <p class="mt-0.5 text-xs text-muted-foreground">
              {{ t('components.legalNotices.modifiedDate', { date: PRODUCT_IDENTITY.modifiedDate }) }}
            </p>
          </div>

          <div class="space-y-1.5 text-foreground">
            <a
              :href="PRODUCT_IDENTITY.upstream.url"
              target="_blank"
              rel="noopener noreferrer"
              class="inline-flex items-center gap-1.5 font-semibold text-primary underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {{ t('components.legalNotices.poweredBy') }}
              <ExternalLink :size="14" aria-hidden="true" />
            </a>
            <p>{{ t('components.legalNotices.copyright') }}</p>
            <p>{{ t('components.legalNotices.contributors') }}</p>
            <p>
              {{ t('components.legalNotices.originalProjectLabel') }}
              <a
                :href="PRODUCT_IDENTITY.upstream.url"
                target="_blank"
                rel="noopener noreferrer"
                class="underline underline-offset-4 hover:text-primary focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {{ PRODUCT_IDENTITY.upstream.url }}
              </a>
            </p>
          </div>

          <p class="text-foreground">{{ t('components.legalNotices.licenseSummary') }}</p>

          <div class="grid gap-2 sm:grid-cols-3">
            <a
              :href="PRODUCT_IDENTITY.sourceUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="inline-flex items-center justify-center gap-1.5 rounded-md border border-border px-3 py-2 font-medium text-foreground outline-hidden hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
            >
              {{ t('components.legalNotices.sourceCode') }}
              <ExternalLink :size="14" aria-hidden="true" />
            </a>
            <a
              :href="PRODUCT_IDENTITY.licenseUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="inline-flex items-center justify-center gap-1.5 rounded-md border border-border px-3 py-2 font-medium text-foreground outline-hidden hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
            >
              {{ t('components.legalNotices.license') }}
              <ExternalLink :size="14" aria-hidden="true" />
            </a>
            <a
              :href="PRODUCT_IDENTITY.additionalTermsUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="inline-flex items-center justify-center gap-1.5 rounded-md border border-border px-3 py-2 font-medium text-foreground outline-hidden hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
            >
              {{ t('components.legalNotices.additionalTerms') }}
              <ExternalLink :size="14" aria-hidden="true" />
            </a>
          </div>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
