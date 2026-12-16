import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Keyboard, Pressable, TextInput, View, useWindowDimensions } from "react-native";
import { Image } from "expo-image";

import { api, DEFAULT_GIF_PAGE_SIZE, MAX_GIF_QUERY_LENGTH, type GifProvider, type IGifResult } from "@refract-chat/sdk";

import { makeStyles, useTheme } from "../contexts/ThemeContext";
import { usePreferences } from "../contexts/PreferencesContext";
import { fonts, radius } from "../theme";
import { Icon } from "./Icon";
import { Sheet } from "./Sheet";
import { Text } from "./Text";

const SEARCH_DEBOUNCE_MS = 300;
const GRID_GAP = 8;
const PROVIDER_LABELS: Record<GifProvider, string> = { klipy: "KLIPY", gifgooder: "GifGooder" };

interface GifPickerSheetProps {
  visible: boolean;
  providers: GifProvider[];
  onClose: () => void;
  onSelect: (gif: IGifResult) => void;
}

/** Browsing is mounted only while the sheet is open, so closing also cancels its search and releases previews. */
export function GifPickerSheet({ visible, providers, onClose, onSelect }: GifPickerSheetProps) {
  const { height } = useWindowDimensions();
  return (
    <Sheet visible={visible} onClose={onClose} title="GIFs" style={{ height: Math.min(height * 0.7, 560) }}>
      {visible && providers.length > 0 ? (
        <GifPicker key={providers.join("|")} providers={providers} onSelect={onSelect} />
      ) : null}
    </Sheet>
  );
}

function GifPicker({ providers, onSelect }: Pick<GifPickerSheetProps, "providers" | "onSelect">) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { preferences } = usePreferences();
  const { width } = useWindowDimensions();
  const [provider, setProvider] = useState(providers[0]);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<IGifResult[]>([]);
  const [resultsFilter, setResultsFilter] = useState<string | null>(null);
  const [nextPage, setNextPage] = useState<number | null>(null);
  const [state, setState] = useState<"loading" | "idle" | "error">("loading");
  const [gridWidth, setGridWidth] = useState(Math.max(1, width - 48));
  const listRef = useRef<FlatList<IGifResult>>(null);
  const requestRef = useRef<AbortController | null>(null);
  const term = query.trim();
  const filter = `${provider}:${term}`;
  // Check the latest typed term as well as cancellation: a response can arrive before an effect cleans up.
  const filterRef = useRef(filter);
  filterRef.current = filter;

  const load = useCallback(async (source: GifProvider, search: string, page: number) => {
    const requestFilter = `${source}:${search}`;
    if (requestRef.current || filterRef.current !== requestFilter) return;
    const controller = new AbortController();
    requestRef.current = controller;
    setState("loading");
    try {
      const options = { provider: source, page, limit: DEFAULT_GIF_PAGE_SIZE, signal: controller.signal };
      const response = search ? await api.gifs.search(search, options) : await api.gifs.trending(options);
      if (controller.signal.aborted || filterRef.current !== requestFilter) return;
      setResults((previous) => {
        const combined = page === 1 ? response.results : [...previous, ...response.results];
        const seen = new Set<string>();
        return combined.filter((gif) => {
          if (seen.has(gif.id)) return false;
          seen.add(gif.id);
          return true;
        });
      });
      setResultsFilter(requestFilter);
      setNextPage(response.nextPage);
      setState("idle");
    } catch {
      if (!controller.signal.aborted && filterRef.current === requestFilter) setState("error");
    } finally {
      if (requestRef.current === controller) requestRef.current = null;
    }
  }, []);

  useEffect(() => {
    requestRef.current?.abort();
    requestRef.current = null;
    setResults([]);
    setResultsFilter(null);
    setNextPage(null);
    setState("loading");
    listRef.current?.scrollToOffset({ offset: 0, animated: false });
    const timer = setTimeout(() => void load(provider, term, 1), term ? SEARCH_DEBOUNCE_MS : 0);
    return () => {
      clearTimeout(timer);
      requestRef.current?.abort();
      requestRef.current = null;
    };
  }, [provider, term, load]);

  const current = resultsFilter === filter;
  const shown = current ? results : [];
  const loading = state === "loading" || (!current && state !== "error");
  const tileWidth = Math.max(1, (gridWidth - GRID_GAP) / 2);
  const retry = () => void load(provider, term, shown.length > 0 ? (nextPage ?? 1) : 1);

  return (
    <View style={styles.content}>
      {providers.length > 1 ? (
        <View style={styles.providers} accessibilityRole="tablist" accessibilityLabel="GIF source">
          {providers.map((source) => (
            <Pressable
              key={source}
              accessibilityRole="tab"
              accessibilityState={{ selected: source === provider }}
              onPress={() => setProvider(source)}
              style={({ pressed }) => [
                styles.provider,
                source === provider && styles.providerSelected,
                pressed && styles.pressed,
              ]}>
              <Text style={[styles.providerLabel, source === provider && styles.providerLabelSelected]}>
                {PROVIDER_LABELS[source]}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}

      <View style={styles.search}>
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search GIFs"
          accessibilityLabel="Search GIFs"
          maxLength={MAX_GIF_QUERY_LENGTH}
          placeholderTextColor={colors.faint}
          selectionColor={colors.accent}
          cursorColor={colors.accent}
          keyboardAppearance={colors.light ? "light" : "dark"}
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
          onSubmitEditing={Keyboard.dismiss}
          style={styles.input}
        />
        {query ? (
          <Pressable
            onPress={() => setQuery("")}
            accessibilityRole="button"
            accessibilityLabel="Clear GIF search"
            style={styles.clear}>
            <Icon name="x" size={18} color={colors.muted} />
          </Pressable>
        ) : null}
      </View>

      <FlatList
        ref={listRef}
        data={shown}
        extraData={tileWidth}
        keyExtractor={(gif) => `${gif.provider}:${gif.id}`}
        numColumns={2}
        columnWrapperStyle={styles.row}
        contentContainerStyle={[styles.grid, shown.length === 0 && styles.emptyGrid]}
        style={styles.list}
        onLayout={(event) => setGridWidth(event.nativeEvent.layout.width)}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        initialNumToRender={8}
        maxToRenderPerBatch={8}
        windowSize={5}
        onEndReachedThreshold={0.5}
        onEndReached={() => {
          if (current && state === "idle" && nextPage !== null && shown.length > 0) {
            void load(provider, term, nextPage);
          }
        }}
        ListHeaderComponent={
          !term && shown.length > 0 ? (
            <Text style={styles.sectionLabel}>{provider === "gifgooder" ? "Newest" : "Trending"}</Text>
          ) : undefined
        }
        ListEmptyComponent={
          <View style={styles.empty}>
            {loading ? (
              <ActivityIndicator color={colors.accent} accessibilityLabel="Loading GIFs" />
            ) : state === "error" ? (
              <>
                <Text style={styles.emptyText}>GIF search is unavailable right now.</Text>
                <Pressable onPress={retry} accessibilityRole="button" style={styles.retry}>
                  <Text style={styles.retryText}>Try again</Text>
                </Pressable>
              </>
            ) : (
              <Text style={styles.emptyText}>{term ? `No GIFs found for "${term}".` : "No GIFs to show yet."}</Text>
            )}
          </View>
        }
        ListFooterComponent={
          shown.length > 0 && (state === "loading" || state === "error") ? (
            <View style={styles.footer}>
              {state === "loading" ? (
                <ActivityIndicator color={colors.accent} accessibilityLabel="Loading more GIFs" />
              ) : (
                <>
                  <Text style={styles.emptyText}>Couldn't load more GIFs.</Text>
                  <Pressable onPress={retry} accessibilityRole="button" style={styles.retry}>
                    <Text style={styles.retryText}>Try again</Text>
                  </Pressable>
                </>
              )}
            </View>
          ) : undefined
        }
        renderItem={({ item }) => (
          <Pressable
            onPress={() => {
              if (filterRef.current === filter) onSelect(item);
            }}
            accessibilityRole="button"
            accessibilityLabel={`Add ${item.title || "GIF"}`}
            style={({ pressed }) => [
              styles.tile,
              { width: tileWidth, height: tileWidth * 0.75 },
              pressed && styles.pressed,
            ]}>
            <Image
              source={{ uri: item.previewUrl }}
              contentFit="contain"
              style={styles.image}
              recyclingKey={item.id}
              autoplay={preferences.autoplayGifs !== false}
              useAppleWebpCodec={false}
            />
          </Pressable>
        )}
      />

      {provider === "klipy" ? <Text style={styles.attribution}>Powered by KLIPY</Text> : null}
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  content: { flex: 1, minHeight: 0, gap: 10 },
  providers: { flexDirection: "row", gap: 6 },
  provider: { minHeight: 40, paddingHorizontal: 12, justifyContent: "center", borderRadius: radius.lg },
  providerSelected: { backgroundColor: colors.accentBg },
  providerLabel: { color: colors.muted, fontFamily: fonts.medium, fontSize: 14 },
  providerLabelSelected: { color: colors.accent },
  pressed: { opacity: 0.65 },
  search: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 48,
    backgroundColor: colors.input,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
  },
  input: { flex: 1, minHeight: 46, paddingHorizontal: 12, color: colors.text, fontFamily: fonts.regular, fontSize: 16 },
  clear: { width: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  list: { flex: 1, minHeight: 0 },
  grid: { gap: GRID_GAP, paddingBottom: 4 },
  row: { gap: GRID_GAP },
  tile: { overflow: "hidden", borderRadius: radius.lg, backgroundColor: colors.surface },
  image: { width: "100%", height: "100%" },
  sectionLabel: { color: colors.faint, fontFamily: fonts.medium, fontSize: 12, paddingBottom: 4 },
  emptyGrid: { flexGrow: 1 },
  empty: { flex: 1, minHeight: 100, alignItems: "center", justifyContent: "center", gap: 8, padding: 16 },
  emptyText: { color: colors.muted, fontSize: 14, textAlign: "center" },
  retry: { minHeight: 44, minWidth: 88, justifyContent: "center", alignItems: "center" },
  retryText: { color: colors.accent, fontFamily: fonts.medium, fontSize: 14 },
  footer: { paddingVertical: 12, alignItems: "center", gap: 4 },
  attribution: { color: colors.faint, fontFamily: fonts.medium, fontSize: 11, textAlign: "right" },
}));
