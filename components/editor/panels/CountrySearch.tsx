"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { enqueueEdit } from "@/components/map/tools/editQueue";
import { TextField } from "@/components/ui/TextField";
import { normalizeSearch, rankName, searchFlags } from "@/lib/flags";
import { getGeoClient } from "@/lib/geoClient";
import { areaKm2 } from "@/lib/geoOperations";
import { cx } from "@/lib/utils";
import { useMapStore } from "@/store/mapStore";
import { selectActiveFaction, useWarStore } from "@/store/warStore";
import type { CountryCollection, CountryFeature, FactionId } from "@/types/war";
import { countryOwner } from "./countryOwner";
import { Hint } from "./layout";

const MAX_RESULTS = 7;
const STATUS_MS = 5000;
/** Below this share of a country, there is nothing left to take: the same rule as a click. */
const ALREADY_OWNED_SHARE = 0.002;
/** Attempts to land a change while something else keeps editing the map. */
const MAX_ATTEMPTS = 4;

export function searchCountries(countries: CountryCollection, query: string): CountryFeature[] {
  const q = normalizeSearch(query);
  if (!q) return [];
  // Borrow the flag aliases, so "uk" and "burma" find a country here too.
  const byCode = new Map(searchFlags(query).map((entry, index) => [entry.code, index]));
  return countries.features
    .flatMap((country) => {
      const { iso2, name } = country.properties;
      const nameRank = rankName(normalizeSearch(name), q);
      const codeRank = iso2 === null ? undefined : byCode.get(iso2);
      if (nameRank === null && codeRank === undefined) return [];
      return [{ country, rank: codeRank ?? 1000 + (nameRank ?? 0), nameRank: nameRank ?? 1000 }];
    })
    // Detached parts share their country's flag: "ukraine" is Ukraine before it is Crimea.
    .sort((a, b) => a.rank - b.rank || a.nameRank - b.nameRank)
    .slice(0, MAX_RESULTS)
    .map((match) => match.country);
}

/** "stale" when another project was opened before it could land. */
type Outcome = "annexed" | "released" | "failed" | "stale";

/** Works like a click on the map: takes what is left of the country, or gives it all up. */
async function transfer(
  country: CountryFeature,
  factionId: FactionId,
  release: boolean,
  epoch: number,
): Promise<Outcome> {
  const { geometry } = country;
  if (useWarStore.getState().projectEpoch !== epoch) return "stale";
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const { territories } = useWarStore.getState().scene;
    const client = getGeoClient();
    let receiver: FactionId | null = release ? null : factionId;
    let update = await client.assignArea(territories, receiver, geometry);
    if (receiver && update.gainedKm2 <= areaKm2(geometry) * ALREADY_OWNED_SHARE) {
      receiver = null;
      update = await client.assignArea(territories, receiver, geometry);
    }
    const { projectEpoch, scene, checkpoint, applyTerritoryUpdate } = useWarStore.getState();
    if (projectEpoch !== epoch) return "stale";
    // A click on the map or an undo got in first: start over from what is there now.
    if (scene.territories !== territories) continue;
    if (Object.keys(update.changed).length > 0) {
      checkpoint();
      // Setting up the map is not a battle: nobody dies for it.
      applyTerritoryUpdate({ ...update, gainedKm2: 0, lostKm2: {} }, receiver);
    }
    return receiver ? "annexed" : "released";
  }
  throw new Error("The map kept changing");
}

/**
 * Waits its turn behind strokes, clicks and earlier searches: typing "poland",
 * Enter, "czechia", Enter must not let the second overwrite the first.
 */
function assignCountry(
  country: CountryFeature,
  factionId: FactionId,
  release: boolean,
): Promise<Outcome> {
  const { projectEpoch } = useWarStore.getState();
  return new Promise((resolve) => {
    enqueueEdit(() =>
      transfer(country, factionId, release, projectEpoch)
        .catch((): Outcome => {
          const { toast } = useWarStore.getState();
          toast("error", `${country.properties.name} could not be reassigned. Try again.`);
          return "failed";
        })
        .then(resolve),
    );
  });
}

/** Type a name, press Enter, and the country changes hands. */
export function CountrySearch() {
  const listId = useId();
  const countries = useMapStore((s) => s.countries);
  const loadError = useMapStore((s) => s.countriesError);
  const territories = useWarStore((s) => s.scene.territories);
  const factions = useWarStore((s) => s.factions);
  const active = useWarStore(selectActiveFaction);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState("");

  const matches = useMemo(
    () => (countries ? searchCountries(countries, query) : []),
    [countries, query],
  );
  const results = useMemo(
    () =>
      matches.map((country) => {
        const ownerId = countryOwner(country, territories);
        return { country, owner: factions.find((f) => f.id === ownerId) ?? null };
      }),
    [matches, territories, factions],
  );

  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(""), STATUS_MS);
    return () => clearTimeout(timer);
  }, [status]);

  if (!active) return null;
  const showList = open && query.trim() !== "" && countries !== null;

  const pick = async (index: number, release: boolean) => {
    const result = results[index];
    if (!result) return;
    const { name } = result.country.properties;
    setQuery("");
    setHighlight(0);
    setStatus("");
    const outcome = await assignCountry(result.country, active.id, release);
    if (outcome === "released") setStatus(`${name} released.`);
    if (outcome === "annexed") setStatus(`${name} annexed to ${active.name}.`);
  };

  return (
    <div className="grid gap-2">
      <div className="relative">
        <TextField
          label="Annex by name"
          placeholder={countries ? "Country name" : loadError ? "Unavailable" : "Loading countries"}
          value={query}
          disabled={!countries}
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="done"
          role="combobox"
          aria-expanded={showList}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={showList && results.length > 0 ? `${listId}-${highlight}` : undefined}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onChange={(e) => {
            setQuery(e.target.value);
            setHighlight(0);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const step = e.key === "ArrowDown" ? 1 : -1;
              setHighlight((i) => (i + step + results.length) % Math.max(1, results.length));
            } else if (e.key === "Enter") {
              e.preventDefault();
              void pick(highlight, e.altKey);
            } else if (e.key === "Escape" && query) {
              e.stopPropagation();
              setQuery("");
            }
          }}
        />
        {showList && (
          <ul
            id={listId}
            role="listbox"
            aria-label="Countries"
            className="absolute inset-x-0 top-full z-10 mt-1 rounded-control border border-white/15 bg-chrome-850 py-1 shadow-xl"
          >
            {results.map(({ country, owner }, index) => (
              <li
                key={country.properties.id}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={index === highlight}
                // Keeps focus in the field, ready for the next country.
                onPointerDown={(e) => e.preventDefault()}
                onPointerMove={() => setHighlight(index)}
                onClick={(e) => void pick(index, e.altKey)}
                className={cx(
                  "menu-row flex h-8 cursor-pointer items-center gap-2 px-2 text-[13px]",
                  index === highlight ? "bg-white/10 text-white" : "text-chrome-100",
                )}
              >
                <span
                  aria-hidden
                  className={cx(
                    "size-2.5 shrink-0 rounded-[2px] border",
                    !owner && "border-chrome-600",
                  )}
                  style={owner ? { background: owner.fill, borderColor: owner.border } : undefined}
                />
                <span className="min-w-0 flex-1 truncate">{country.properties.name}</span>
                <span className="max-w-[45%] shrink-0 truncate text-xs text-chrome-400">
                  {owner?.id === active.id ? "Release" : (owner?.name ?? "Neutral")}
                </span>
              </li>
            ))}
            {results.length === 0 && (
              <li className="px-2 py-1.5 text-[13px] text-chrome-400">No country by that name</li>
            )}
          </ul>
        )}
      </div>
      <p role="status" className="text-xs text-chrome-300 empty:hidden">
        {status}
      </p>
      {loadError && !countries && (
        <Hint>Country shapes did not load, so annexing is off. The brush still works.</Hint>
      )}
    </div>
  );
}
