<script setup lang="ts">
import type { DeliveryAttention } from "@satlink/shared";
import { STATE_CHIPS, attentionSentence, sinceText } from "../../lib/delivery";
import Card from "../Card.vue";
import DeliveryChip from "./DeliveryChip.vue";

defineProps<{ items: DeliveryAttention[]; now: number }>();
</script>

<template>
  <Card class="attention" aria-label="Needs attention">
    <div class="card-head">
      <h2>Needs attention</h2>
      <span class="aside">failed, rolled back, unconfirmed, unreachable or gone quiet</span>
    </div>
    <p v-if="items.length === 0" class="empty">
      Nothing is failed, rolled back, unconfirmed, unreachable or gone quiet.
    </p>
    <div v-else class="scroll">
      <table class="delivery-table">
        <thead>
          <tr>
            <th scope="col" style="width: 18%">Service</th>
            <th scope="col" style="width: 14%">Environment</th>
            <th scope="col" style="width: 48%">What the ledger says</th>
            <th scope="col" style="width: 20%">Since first seen</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="item in items" :key="`${item.service}:${item.env}`">
            <th scope="row">{{ item.service }}</th>
            <td>{{ item.env }}</td>
            <td>
              <div class="pair">
                <DeliveryChip v-bind="STATE_CHIPS[item.state]" />
                <span>{{ attentionSentence(item) }}</span>
              </div>
            </td>
            <td class="mono">{{ sinceText(item.since, now) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </Card>
</template>

<style scoped src="./table.css"></style>
