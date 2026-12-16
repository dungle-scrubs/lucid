# Changelog

## [0.8.3](https://github.com/dungle-scrubs/lucid/compare/v0.8.2...v0.8.3) (2026-12-16)


### Changed

* track project grants for new checkouts ([#361](https://github.com/dungle-scrubs/lucid/issues/361)) ([eef84ae](https://github.com/dungle-scrubs/lucid/commit/eef84aee66269a31fe5a2bd023c2a78191d15179))

## [0.8.2](https://github.com/dungle-scrubs/lucid/compare/v0.8.1...v0.8.2) (2026-12-12)


### Added

* send files in managed chat and keep rapid save labels current ([#359](https://github.com/dungle-scrubs/lucid/issues/359)) ([7583c55](https://github.com/dungle-scrubs/lucid/commit/7583c557c653c4ed566f00c3986a28d37210e33f))

## [0.8.1](https://github.com/dungle-scrubs/lucid/compare/v0.8.0...v0.8.1) (2026-12-12)


### Added

* name the HCN setting that broke inspection (RFC 36, ticket 5) ([#356](https://github.com/dungle-scrubs/lucid/issues/356)) ([f5f3dfc](https://github.com/dungle-scrubs/lucid/commit/f5f3dfca2399b8798bba3a7b87439a2f78a5467b))


### Fixed

* attribute hcn 0.10 session turns and subagent messages correctly ([#350](https://github.com/dungle-scrubs/lucid/issues/350)) ([9729e5d](https://github.com/dungle-scrubs/lucid/commit/9729e5da82ad63b8f16adbe47b5190a629387cc9))
* choose the Node that runs a package-local hcn (RFC 36, ticket 1) ([#352](https://github.com/dungle-scrubs/lucid/issues/352)) ([ad56d75](https://github.com/dungle-scrubs/lucid/commit/ad56d75eabc9bed3fb9dd23b16b77bf4fbf4914b))
* **ci:** approve the release pull request's own runs ([#348](https://github.com/dungle-scrubs/lucid/issues/348)) ([be91e0f](https://github.com/dungle-scrubs/lucid/commit/be91e0f2dea52113cf20eba2a251512bf3f3edc2))
* name an hcn that never started (RFC 36, ticket 2) ([#353](https://github.com/dungle-scrubs/lucid/issues/353)) ([2a1ff59](https://github.com/dungle-scrubs/lucid/commit/2a1ff59d9ce546afca6ecc9ee3cb4adc5863dbd2))
* pin hcn 0.10.4 so Claude Fable 5.2 runs headless ([#349](https://github.com/dungle-scrubs/lucid/issues/349)) ([18423a7](https://github.com/dungle-scrubs/lucid/commit/18423a7a1c084b3d95189c0235fb73f2af875564))
* preserve unsaved document edits and notes and verify handoff retries ([#358](https://github.com/dungle-scrubs/lucid/issues/358)) ([bb21d9c](https://github.com/dungle-scrubs/lucid/commit/bb21d9c92e01e4be100418eb167cfcb7598ba056))
* setup reports which Node its hooks will use (RFC 36, ticket 4) ([#355](https://github.com/dungle-scrubs/lucid/issues/355)) ([8568b9d](https://github.com/dungle-scrubs/lucid/commit/8568b9d27e77a57f0596483f6ec07ed58ee5927a))
* show why a native registration failed ([#354](https://github.com/dungle-scrubs/lucid/issues/354)) ([d46fd86](https://github.com/dungle-scrubs/lucid/commit/d46fd8645025ff18e2131abcf8a1272e194ceedf))


### Changed

* keep the synthetic native owner off real PIDs ([#343](https://github.com/dungle-scrubs/lucid/issues/343)) ([4fd7cc6](https://github.com/dungle-scrubs/lucid/commit/4fd7cc62b0e3ea6b8044929bf4198e064164b308))
* move public macOS checks to hosted runners ([#346](https://github.com/dungle-scrubs/lucid/issues/346)) ([f3092f9](https://github.com/dungle-scrubs/lucid/commit/f3092f9e7153b1ae4ccf9963a769723b2c349fc4))
* release with release-please, test on mini, publish with npm trusted publishing ([#344](https://github.com/dungle-scrubs/lucid/issues/344)) ([0304eaa](https://github.com/dungle-scrubs/lucid/commit/0304eaaa462b603f7a2c564f45caeb6b80f01073))
* **rfc:** accept RFC 36, HCN interpreter resolution and visible registration failures ([#351](https://github.com/dungle-scrubs/lucid/issues/351)) ([d0a69d3](https://github.com/dungle-scrubs/lucid/commit/d0a69d310bd3240511d39e90d946397ed42d4b77))
* **rfc:** record RFC 36 as implemented ([#357](https://github.com/dungle-scrubs/lucid/issues/357)) ([24305bf](https://github.com/dungle-scrubs/lucid/commit/24305bfe4b018d6d381058dda4b0ee17bf1af01c))
* run the runner-policy guard on release pull requests ([#347](https://github.com/dungle-scrubs/lucid/issues/347)) ([a16686e](https://github.com/dungle-scrubs/lucid/commit/a16686e45c1c65b91283c702751c46b7c96a8b3b))
