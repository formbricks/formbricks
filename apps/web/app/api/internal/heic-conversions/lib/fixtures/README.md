`tiny.heic` is an original 16 × 16 solid RGB (40, 120, 180) image, generated for these tests.
It contains no customer data or external artwork.

The source was a PNG with that size and color, converted using macOS ImageIO:

```sh
sips -s format heic tiny.png --out tiny.heic
```

The fixture exercises the real HEIC metadata reader and JPEG conversion without allocating a large image.
