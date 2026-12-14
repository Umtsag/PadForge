# Katkıda Bulunma

Hata bildirimi, düzeltme ve yeni özellik önerileri için issue veya pull request açabilirsiniz.

## Yerel geliştirme

Gerekenler: Windows 10/11, Node.js 20+ ve Rust (stable).

```powershell
npm install

# Yalnızca arayüz (tarayıcıda sahte kontrolcü verisiyle çalışır)
npm run dev

# Tam masaüstü uygulaması (Tauri + Rust arka ucu)
npm run tauri dev
```

## Pull request öncesi kontroller

Değişiklikleri göndermeden önce aşağıdaki komutların hatasız geçtiğinden emin olun:

```powershell
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --lib -- -D warnings
npm run build
```

Kod tarafında küçük, tek bir soruna odaklanan değişiklikler incelemeyi kolaylaştırır.

## Hata bildirirken eklenecekler

Bir hata açarken mümkünse şunları paylaşın:

- Windows sürümü (ör. Windows 11 23H2)
- Kontrolcü modeli ve bağlantı şekli (USB / Bluetooth)
- Uygulamada görünen aktarım türü (XInput veya DirectInput)
- Sürücü durumu penceresindeki ViGEmBus / HidHide bilgisi
- Hatayı tekrar etmek için izlenen adımlar
