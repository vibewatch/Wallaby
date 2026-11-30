# Extractor site configs

This package contains the host-specific extraction rules consumed by `@wallaby/extractor`. The data is mirrored from [`j0k3r/graby-site-config`](https://github.com/j0k3r/graby-site-config), which in turn synchronizes FiveFilters' site configuration collection.

The config corpus is declared CC0-1.0 by its upstream Composer package. See `SOURCE.md` for the exact snapshot used here.

Configs for sites that no longer exist are deleted rather than shipped: `npm run site-configs:retire` finds them and, with `--write`, removes them. `npm run site-configs:refresh` mirrors upstream as it is, so run it again after a refresh.
