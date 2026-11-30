# Extractor site configs

This package contains the host-specific extraction rules consumed by `@wallaby/extractor`. The data is mirrored from [`j0k3r/graby-site-config`](https://github.com/j0k3r/graby-site-config), which in turn synchronizes FiveFilters' site configuration collection.

The config corpus is declared CC0-1.0 by its upstream Composer package. See `SOURCE.md` for the exact snapshot used here.

Configs for sites that no longer exist are not shipped. `retired.json` lists each, with the reason (`domain`: the name no longer exists; `unreachable`: nothing answers and the Internet Archive has no working capture from the last year; `parked`: a parking or for-sale page answers) and what the check saw. `npm run site-configs:retire` finds them, and `npm run site-configs:refresh` leaves them out. To restore one whose site has come back, delete its entry and refresh.
