# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/2.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.1.0] - 2026-12-04

### New Features

* Each kept site has a Keep history checkbox. Uncheck it, and the site's history is deleted at each clear like any other site's, while its cookies and site data stay and you stay signed in. Sites you kept before keep their history until you uncheck the box.
* A kept subdomain can choose differently from its site: with example.com kept and mail.example.com kept with Keep history unchecked, only mail.example.com loses its history. The settings page lists the subdomain under its site, with a note when their choices differ.
* Export writes clear-history after each site whose history is cleared, and Import reads it. Files exported by earlier versions import as before, with every site keeping its history.
* The warnings before turning on clearing and before Clear Leftovers say when kept sites lose their history.
* Firefox for Android clears no history, so it shows no checkbox.

## [1.0.1] - 2026-10-29

### New Features

* The extension now speaks your browser's language. It is translated into every language the Chrome Web Store supports and falls back to English for any other.
* The settings page, its warnings and dialogs, the report of the last clear, and the store description are all translated. Counts use each language's plural forms, dates follow its format, and the page is laid out right to left in Arabic, Hebrew and Persian.

## [1.0.0] - 2026-10-17

### New Features

* Initial Release.
