"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { searchCountries } from "@/components/editor/panels/CountrySearch";
import { FlagImage } from "@/components/ui/FlagImage";
import { TextField } from "@/components/ui/TextField";
import { homeOf } from "@/lib/battle/roster";
import { cx } from "@/lib/utils";
import { useBattleStore } from "@/store/battleStore";
import { useMapStore } from "@/store/mapStore";
import { addCountry, countryName, flagFor, nameOf, showSidesOnMap } from "./battleActions";

interface CountryFieldProps {
  label: string;
  placeholder: string;
  /** Returns true once there is no more to pick: a phone then puts its keyboard away. */
  onPick(id: string): boolean;
}

/** Finds a country by name. */
export function CountryField({ label, placeholder, onPick }: CountryFieldProps) {
  const listId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const countries = useMapStore((s) => s.countries);
  const loadError = useMapStore((s) => s.countriesError);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const [open, setOpen] = useState(false);
  const results = useMemo(() => {
    if (!countries) return [];
    // Alaska fights as the United States, so that is what the list offers.
    const homes = searchCountries(countries, query).map(({ properties }) => homeOf(properties.id));
    return [...new Set(homes)].slice(0, 6).map((id) => ({ id, name: countryName(id) }));
  }, [countries, query]);
  const showList = open && query.trim() !== "" && countries !== null;

  // An on-screen keyboard leaves little room: the field goes to the top, the list below it.
  useEffect(() => {
    if (!showList) return;
    const lift = () => ref.current?.scrollIntoView({ block: "start" });
    lift();
    window.addEventListener("resize", lift);
    return () => window.removeEventListener("resize", lift);
  }, [showList]);

  const pick = (index: number) => {
    const country = results[index];
    if (!country) return;
    const isDone = onPick(country.id);
    setQuery("");
    setHighlight(0);
    if (isDone) {
      // Both are there: puts the keyboard of a phone away and shows the pair.
      ref.current?.querySelector("input")?.blur();
      ref.current?.closest(".battle-body")?.scrollTo({ top: 0 });
    }
  };

  return (
    <div ref={ref} className="relative scroll-mt-1">
      <TextField
        label={label}
        hideLabel
        placeholder={
          countries ? placeholder : loadError ? "Countries did not load" : "Loading countries"
        }
        value={query}
        disabled={!countries}
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="done"
        role="combobox"
        aria-expanded={showList}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={
          showList && results.length > 0 ? `${listId}-${highlight}` : undefined
        }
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
            pick(highlight);
          } else if (e.key === "Escape" && query) {
            e.stopPropagation();
            setQuery("");
          }
        }}
      />
      {showList && (
        <ul id={listId} role="listbox" aria-label="Countries" className="battle-results">
          {results.map(({ id, name }, index) => (
            <li
              key={id}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === highlight}
              // Keeps focus in the field, ready for the next country.
              onPointerDown={(e) => e.preventDefault()}
              onPointerMove={() => setHighlight(index)}
              onClick={() => pick(index)}
              className={cx("battle-results__item", index === highlight && "is-active")}
            >
              <FlagImage flag={flagFor(id)} width={80} className="h-4 w-6" />
              <span className="min-w-0 flex-1 truncate">{name}</span>
            </li>
          ))}
          {results.length === 0 && (
            <li className="px-3 py-2 text-[13px] text-chrome-400">No country by that name</li>
          )}
        </ul>
      )}
    </div>
  );
}

/** Finds a country for the side whose turn it is. */
export function CountryPicker() {
  const side = useBattleStore((s) => s.sides[s.activeSide]);
  const isDuel = useBattleStore((s) => s.mode === "duel");
  const target = side ? nameOf(side) : "";
  return (
    <CountryField
      label={isDuel ? "Find a country" : `Find a country for ${target}`}
      placeholder={isDuel ? "Search countries" : `Add to ${target}`}
      onPick={(id) => {
        if (addCountry(id)) showSidesOnMap();
        const { mode, sides } = useBattleStore.getState();
        return mode === "duel" && sides.every((s) => s.countryIds.length > 0);
      }}
    />
  );
}
