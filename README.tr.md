# PadForge

[English](README.md) | Türkçe

Windows 10/11 için XInput ve DirectInput oyun kollarını sanal Xbox 360 kontrolcüsüne yönlendiren masaüstü aracı.

Özellikle arızalı veya sürekli basılı kalan tetik/tuşları yoksayıp başka tuşlara ya da 2'li kombinasyonlara atamak, analog çubukların ölü bölge ve tepki eğrisini ayarlamak ve kontrolcü tuşlarına makro bağlamak için yazıldı.

## Ne işe yarar?

- Aynı anda 4 adede kadar fiziksel kontrolcüyü yönetir.
- Boşta tarama ile takılı kalan tuşları, sürekli 255 okuyan tetikleri ve kayan analog eksenleri otomatik algılar.
- Adım adım tanıtma sihirbazı ile tuşları ve çubuk yönlerini kolayca eşleştirir.
- Tek tuş, 2'li tuş kombinasyonu (ör. `L3 + LB -> LT`) veya eksen ataması destekler; kombinasyon kaynak tuşlarını oyundan gizleyebilir.
- Canlı test ekranında 2D analog radar, tetik seviyeleri, ham ve sanal çıktı karşılaştırması ile ölü bölge/hassasiyet/eğri ayarı sunar.
- 5 farklı makro tipi destekler: kombinasyon atama, zamanlı tuş dizisi (kayıt destekli), turbo, bas-bırak kilit ve klavye/fare çıktısı.
- ViGEmBus ile sanal Xbox 360 çıkışı oluşturur; HidHide kuruluysa fiziksel kontrolcüyü oyunlardan gizleyerek çift girişi önler.
- İsteğe bağlı olarak Windows açılışında otomatik başlar ve kapatıldığında sistem tepsisinde çalışmaya devam eder.

## Gereksinimler

- Windows 10 veya Windows 11 (64-bit)
- [ViGEmBus](https://github.com/nefarius/ViGEmBus/releases) (sanal Xbox 360 sürücüsü)
- [HidHide](https://github.com/nefarius/HidHide/releases) (çift girişi önlemek için önerilir)
- Microsoft Edge WebView2 Runtime (Windows 11'de hazır gelir)

## Kurulum

### Hazır kurulum

Releases sayfasından `PadForge_0.1.0_x64-setup.exe` dosyasını indirip kurabilirsiniz.

Sürücüleri tek seferde kontrol edip eksikleri kurmak için `installer/PadForge_Kurulum.bat` dosyasını çalıştırabilirsiniz. Betik eksik ViGEmBus, HidHide ve WebView2 bileşenlerini otomatik kurar.

PowerShell üzerinden yalnızca belirli adımları çalıştırmak için:

```powershell
# Sadece sürücü ve sistem durumunu kontrol et
powershell -ExecutionPolicy Bypass -File .\installer\PadForge_Kurulum.ps1 -CheckOnly

# Uygulamayı kurmadan sadece eksik sürücüleri kur
powershell -ExecutionPolicy Bypass -File .\installer\PadForge_Kurulum.ps1 -SkipAppInstall
```

### Kaynak koddan derleme

Gerekenler: Node.js 20+ ve Rust (stable).

```powershell
npm install
npm run tauri dev
```

Üretim derlemesi ve NSIS kurulum paketi için:

```powershell
npm run tauri build
```

Fiziksel kontrolcü veya Tauri olmadan yalnızca arayüzü tarayıcıda görmek için:

```powershell
npm run dev
```

## Proje yapısı

- `src/` — React + TypeScript + Tailwind arayüzü, canlı telemetri ekranları ve kontrolcü çizimi
- `src-tauri/src/` — Rust arka ucu (XInput/DirectInput okuma, remapping, makro motoru, kalibrasyon, ViGEmBus, HidHide, SendInput)
- `installer/` — Windows sürücü kontrol ve kurulum betikleri (`PadForge_Kurulum.bat`, `PadForge_Kurulum.ps1`)

## Notlar

- HidHide ilk kez kurulduğunda sürücünün devreye girmesi için bilgisayarı yeniden başlatmanız gerekebilir.
- Sürücü kurulumu veya HidHide cihaz gizleme işlemleri yönetici izni gerektirebilir.
- Profiller `%APPDATA%\PadForge\profiles.json` altında saklanır.

## Lisans

Bu proje MIT lisansı ile dağıtılır. Ayrıntılar için [LICENSE](LICENSE) dosyasına bakın.
