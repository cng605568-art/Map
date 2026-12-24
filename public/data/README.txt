countries-50m.json
  TopoJSON, one object "countries", properties { id, name, iso2 }.
  Source: Natural Earth 1:50m "Admin 0 - Countries" (public domain),
  https://github.com/nvkelso/natural-earth-vector, geojson/ne_50m_admin_0_countries.geojson
  Built by scripts/build-countries.mjs. Outlines are not simplified. Differences from the source:
  - Antarctica is left out: Mercator closes it with a straight band along the bottom edge.
  - Detached overseas parts are countries of their own, so clicking France takes only
    metropolitan France: French Guiana, Guadeloupe, Martinique, Réunion, Mayotte, Svalbard,
    Jan Mayen, Caribbean Netherlands, Madeira, Azores, Canary Islands, Alaska, Hawaii, Tokelau,
    Galápagos Islands, Easter Island, Christmas Island and Cocos Islands.
  - Crimea, drawn as part of Russia in the source, is a feature of its own (flag: Ukraine),
    so either side can be given it with one click.
  - Names are the everyday English ones.

country-stats.json
  For Battle mode: { id: [people in thousands, GDP in million USD, capital, longitude, latitude] }.
  Source: the same Natural Earth files (population and GDP estimates) and its populated places.
  Built by scripts/build-country-stats.mjs. Army sizes are worked out from the first two in
  lib/battle/roster.ts; they are game figures, not real troop counts. Alaska and Hawaii fight with
  the United States, the Canary Islands with Spain, Madeira and the Azores with Portugal, the
  Galápagos with Ecuador, and Crimea with Ukraine, whose flag it carries on this map.

../scenarios/europe-1939.json
  A Frontline Studio project built from the file above by scripts/build-demo.mjs.
  The borders of 1939 and the fronts are hand-drawn approximations. Troop and casualty
  figures are illustrative, not sourced statistics. Flags are present-day national flags.
