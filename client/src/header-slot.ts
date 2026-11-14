import type { InjectionKey, Ref } from "vue";

// The element in the app header that board controls are teleported into.
export const HEADER_SLOT: InjectionKey<Ref<HTMLElement | null>> = Symbol("header-slot");
