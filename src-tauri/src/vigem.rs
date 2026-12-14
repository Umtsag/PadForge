//! Direct kernel IOCTL client for ViGEmBus (Xbox 360 Wired virtual controller ONLY).
//!
//! Uses official Nefarius ViGEmBus `BusShared.h` interface GUID and IOCTL codes:
//! - GUID: `{96E42B22-F5E9-42F8-B043-ED0F932F014F}`
//! - `IOCTL_VIGEM_PLUGIN_TARGET`       = `0x002AA004`
//! - `IOCTL_VIGEM_UNPLUG_TARGET`       = `0x002AA008`
//! - `IOCTL_VIGEM_CHECK_VERSION`       = `0x002AA00C`
//! - `IOCTL_VIGEM_WAIT_DEVICE_READY`   = `0x002AA010`
//! - `IOCTL_XUSB_REQUEST_NOTIFICATION` = `0x002AE804`
//! - `IOCTL_XUSB_SUBMIT_REPORT`        = `0x002AA808`
//! - `IOCTL_XUSB_GET_USER_INDEX`       = `0x002AE81C`

use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU32, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

/// Standard Xbox 360 Wired USB Vendor / Product IDs.
pub const XBOX360_VENDOR_ID: u16 = 0x045E;
pub const XBOX360_PRODUCT_ID: u16 = 0x028E;

/// ViGEmBus common protocol version (`VIGEM_COMMON_VERSION`).
pub const VIGEM_COMMON_VERSION: u32 = 0x0001;

/// `VIGEM_TARGET_TYPE::Xbox360Wired`.
pub const TARGET_TYPE_XBOX360_WIRED: u32 = 0;

/// Official ViGEmBus `BusShared.h` IOCTL control codes.
pub const IOCTL_VIGEM_PLUGIN_TARGET: u32 = 0x002AA004;
pub const IOCTL_VIGEM_UNPLUG_TARGET: u32 = 0x002AA008;
pub const IOCTL_VIGEM_CHECK_VERSION: u32 = 0x002AA00C;
pub const IOCTL_VIGEM_WAIT_DEVICE_READY: u32 = 0x002AA010;
pub const IOCTL_XUSB_REQUEST_NOTIFICATION: u32 = 0x002AE804;
pub const IOCTL_XUSB_SUBMIT_REPORT: u32 = 0x002AA808;
pub const IOCTL_XUSB_GET_USER_INDEX: u32 = 0x002AE81C;

/// `XUSB_REPORT` matching ViGEmBus `BusShared.h` binary layout (12 bytes).
#[repr(C)]
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct XusbReport {
    pub w_buttons: u16,
    pub b_left_trigger: u8,
    pub b_right_trigger: u8,
    pub s_thumb_lx: i16,
    pub s_thumb_ly: i16,
    pub s_thumb_rx: i16,
    pub s_thumb_ry: i16,
}

#[repr(C)]
#[derive(Debug, Clone, Copy)]
struct VigemCheckVersion {
    size: u32,
    version: u32,
}

#[repr(C)]
#[derive(Debug, Clone, Copy)]
struct VigemPluginTarget {
    size: u32,
    serial_no: u32,
    target_type: u32,
    vendor_id: u16,
    product_id: u16,
}

#[repr(C)]
#[derive(Debug, Clone, Copy)]
struct VigemUnplugTarget {
    size: u32,
    serial_no: u32,
}

#[repr(C)]
#[derive(Debug, Clone, Copy)]
struct VigemWaitDeviceReady {
    size: u32,
    serial_no: u32,
}

#[repr(C)]
#[derive(Debug, Clone, Copy)]
struct XusbSubmitReport {
    size: u32,
    serial_no: u32,
    report: XusbReport,
}

#[repr(C)]
#[derive(Debug, Clone, Copy)]
struct XusbRequestNotification {
    size: u32,
    serial_no: u32,
    large_motor: u8,
    small_motor: u8,
    led_number: u8,
    _pad: u8,
}

#[repr(C)]
#[derive(Debug, Clone, Copy)]
struct XusbGetUserIndex {
    size: u32,
    serial_no: u32,
    user_index: u32,
}

/// Shared rumble feedback state updated asynchronously by the ViGEm notification thread.
#[derive(Debug)]
pub struct RumbleState {
    /// Packed `((large_motor as u16) << 8) | (small_motor as u16)`.
    packed_motors: AtomicU16,
    /// Set to `true` whenever a new rumble packet arrives from ViGEmBus.
    dirty: AtomicBool,
}

impl RumbleState {
    pub fn new() -> Self {
        Self {
            packed_motors: AtomicU16::new(0),
            dirty: AtomicBool::new(false),
        }
    }

    pub fn update(&self, large_motor: u8, small_motor: u8) {
        let packed = ((large_motor as u16) << 8) | (small_motor as u16);
        self.packed_motors.store(packed, Ordering::Release);
        self.dirty.store(true, Ordering::Release);
    }

    /// Consumes a pending rumble update if one arrived since the last check.
    /// Returns `Some((large_motor, small_motor))`.
    pub fn take_pending(&self) -> Option<(u8, u8)> {
        if self.dirty.swap(false, Ordering::AcqRel) {
            let packed = self.packed_motors.load(Ordering::Acquire);
            Some(((packed >> 8) as u8, (packed & 0xFF) as u8))
        } else {
            None
        }
    }
}

impl Default for RumbleState {
    fn default() -> Self {
        Self::new()
    }
}

/// Summary of ViGEmBus driver availability on this system.
#[derive(Debug, Clone)]
pub struct VigemDriverInfo {
    pub installed: bool,
    pub version: Option<String>,
}

/// Global monotonically increasing serial counter so every plugged-in Xbox 360 target gets a unique serial.
static NEXT_SERIAL: AtomicU32 = AtomicU32::new(1);

#[cfg(windows)]
mod win_impl {
    use super::*;
    use std::ffi::c_void;
    use std::mem::{size_of, zeroed};
    use std::ptr::{null, null_mut};
    use windows_sys::core::GUID;
    use windows_sys::Win32::Devices::DeviceAndDriverInstallation::{
        SetupDiDestroyDeviceInfoList, SetupDiEnumDeviceInterfaces, SetupDiGetClassDevsW,
        SetupDiGetDeviceInterfaceDetailW, DIGCF_DEVICEINTERFACE, DIGCF_PRESENT,
        SP_DEVICE_INTERFACE_DATA, SP_DEVICE_INTERFACE_DETAIL_DATA_W,
    };
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_IO_PENDING, HANDLE, INVALID_HANDLE_VALUE, WAIT_OBJECT_0,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, FILE_ATTRIBUTE_NORMAL, FILE_FLAG_OVERLAPPED, FILE_SHARE_READ,
        FILE_SHARE_WRITE, OPEN_EXISTING,
    };
    use windows_sys::Win32::System::IO::{
        CancelIoEx, DeviceIoControl, GetOverlappedResult, OVERLAPPED,
    };
    use windows_sys::Win32::System::Threading::{
        CreateEventW, SetEvent, WaitForMultipleObjects, WaitForSingleObject, INFINITE,
    };

    const GENERIC_READ_FLAG: u32 = 0x8000_0000;
    const GENERIC_WRITE_FLAG: u32 = 0x4000_0000;

    /// `{96E42B22-F5E9-42F8-B043-ED0F932F014F}`
    const GUID_DEVINTERFACE_BUSENUM_VIGEM: GUID = GUID {
        data1: 0x96E4_2B22,
        data2: 0xF5E9,
        data3: 0x42F8,
        data4: [0xB0, 0x43, 0xED, 0x0F, 0x93, 0x2F, 0x01, 0x4F],
    };

    /// Wraps a raw Win32 `HANDLE` so it can cross threads safely when synchronized.
    struct SendHandle(HANDLE);
    unsafe impl Send for SendHandle {}
    unsafe impl Sync for SendHandle {}

    /// Finds the device interface symbolic link path for ViGEmBus via SetupAPI.
    fn find_vigem_device_path() -> Result<Vec<u16>, String> {
        unsafe {
            let dev_info = SetupDiGetClassDevsW(
                &GUID_DEVINTERFACE_BUSENUM_VIGEM,
                null(),
                null_mut(),
                DIGCF_PRESENT | DIGCF_DEVICEINTERFACE,
            );
            if dev_info == INVALID_HANDLE_VALUE as isize {
                return Err("ViGEmBus aygıt arayüzü aranamadı (SetupDiGetClassDevsW).".into());
            }

            let mut iface_data: SP_DEVICE_INTERFACE_DATA = zeroed();
            iface_data.cbSize = size_of::<SP_DEVICE_INTERFACE_DATA>() as u32;

            let enum_ok = SetupDiEnumDeviceInterfaces(
                dev_info,
                null(),
                &GUID_DEVINTERFACE_BUSENUM_VIGEM,
                0,
                &mut iface_data,
            );
            if enum_ok == 0 {
                SetupDiDestroyDeviceInfoList(dev_info);
                return Err("ViGEmBus sürücüsü sistemde bulunamadı.".into());
            }

            let mut required_size: u32 = 0;
            SetupDiGetDeviceInterfaceDetailW(
                dev_info,
                &iface_data,
                null_mut(),
                0,
                &mut required_size,
                null_mut(),
            );
            if required_size == 0 {
                SetupDiDestroyDeviceInfoList(dev_info);
                return Err("ViGEmBus arayüz detay boyutu alınamadı.".into());
            }

            let mut buffer = vec![0u8; required_size as usize];
            let detail_ptr = buffer.as_mut_ptr() as *mut SP_DEVICE_INTERFACE_DETAIL_DATA_W;
            // On x64 Windows, cbSize for SP_DEVICE_INTERFACE_DETAIL_DATA_W is 8 (4 byte DWORD + 2 byte WCHAR + 2 pad).
            (*detail_ptr).cbSize = size_of::<SP_DEVICE_INTERFACE_DETAIL_DATA_W>() as u32;

            let detail_ok = SetupDiGetDeviceInterfaceDetailW(
                dev_info,
                &iface_data,
                detail_ptr,
                required_size,
                null_mut(),
                null_mut(),
            );
            SetupDiDestroyDeviceInfoList(dev_info);

            if detail_ok == 0 {
                return Err(format!(
                    "ViGEmBus aygıt yolu okunamadı (Win32 hata: {}).",
                    GetLastError()
                ));
            }

            let path_offset = 4usize; // offset of DevicePath after cbSize (u32)
            let wide_slice = std::slice::from_raw_parts(
                buffer.as_ptr().add(path_offset) as *const u16,
                (required_size as usize - path_offset) / 2,
            );
            let nul_pos = wide_slice.iter().position(|&c| c == 0).unwrap_or(wide_slice.len());
            let mut result = wide_slice[..nul_pos].to_vec();
            result.push(0);
            Ok(result)
        }
    }

    /// Opens an overlapped kernel handle to the ViGEmBus device interface.
    fn open_vigem_handle() -> Result<HANDLE, String> {
        let path = find_vigem_device_path()?;
        unsafe {
            let handle = CreateFileW(
                path.as_ptr(),
                GENERIC_READ_FLAG | GENERIC_WRITE_FLAG,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                null(),
                OPEN_EXISTING,
                FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OVERLAPPED,
                null_mut(),
            );
            if handle == INVALID_HANDLE_VALUE || handle.is_null() {
                return Err(format!(
                    "ViGEmBus sürücüsü açılamadı (Win32 hata: {}).",
                    GetLastError()
                ));
            }
            Ok(handle)
        }
    }

    /// Performs a synchronous (internally overlapped with timeout) `DeviceIoControl` call.
    fn ioctl_sync<In, Out>(
        handle: HANDLE,
        code: u32,
        input: &In,
        output: Option<&mut Out>,
        timeout_ms: u32,
    ) -> Result<u32, u32> {
        unsafe {
            let event = CreateEventW(null(), 1, 0, null());
            if event.is_null() {
                return Err(GetLastError());
            }

            let mut overlapped: OVERLAPPED = zeroed();
            overlapped.hEvent = event;

            let (out_ptr, out_len) = match output {
                Some(o) => (o as *mut Out as *mut c_void, size_of::<Out>() as u32),
                None => (null_mut(), 0),
            };

            let mut bytes_returned: u32 = 0;
            let ok = DeviceIoControl(
                handle,
                code,
                input as *const In as *const c_void,
                size_of::<In>() as u32,
                out_ptr,
                out_len,
                &mut bytes_returned,
                &mut overlapped,
            );

            if ok == 0 {
                let err = GetLastError();
                if err != ERROR_IO_PENDING {
                    CloseHandle(event);
                    return Err(err);
                }

                let wait_res = WaitForSingleObject(event, timeout_ms);
                if wait_res != WAIT_OBJECT_0 {
                    CancelIoEx(handle, &overlapped);
                    // Wait for the kernel to finish cancelling so stack-allocated OVERLAPPED
                    // and output buffers are never written after this frame returns.
                    let _ = GetOverlappedResult(handle, &overlapped, &mut bytes_returned, 1);
                    CloseHandle(event);
                    return Err(0x0000_05B4); // ERROR_TIMEOUT
                }

                let ov_ok = GetOverlappedResult(handle, &overlapped, &mut bytes_returned, 0);
                CloseHandle(event);
                if ov_ok == 0 {
                    return Err(GetLastError());
                }
                Ok(bytes_returned)
            } else {
                CloseHandle(event);
                Ok(bytes_returned)
            }
        }
    }

    /// Checks whether ViGEmBus is installed and responds to `IOCTL_VIGEM_CHECK_VERSION`.
    pub fn check_driver_info() -> VigemDriverInfo {
        let handle = match open_vigem_handle() {
            Ok(h) => h,
            Err(_) => {
                return VigemDriverInfo {
                    installed: false,
                    version: None,
                };
            }
        };

        let req = VigemCheckVersion {
            size: size_of::<VigemCheckVersion>() as u32,
            version: VIGEM_COMMON_VERSION,
        };
        let ok = ioctl_sync::<VigemCheckVersion, VigemCheckVersion>(
            handle,
            IOCTL_VIGEM_CHECK_VERSION,
            &req,
            None,
            1500,
        )
        .is_ok();

        unsafe {
            CloseHandle(handle);
        }

        VigemDriverInfo {
            installed: ok,
            version: if ok {
                Some("1.x (BusShared v1)".to_string())
            } else {
                None
            },
        }
    }

    /// A plugged-in virtual Xbox 360 Wired controller backed by a dedicated ViGEmBus handle.
    ///
    /// Unplugs itself cleanly and stops its rumble listener thread on `Drop`.
    pub struct VirtualXbox360 {
        handle: HANDLE,
        serial_no: u32,
        user_index: Option<u8>,
        rumble: Arc<RumbleState>,
        stop_event: HANDLE,
        stop_flag: Arc<AtomicBool>,
        notify_thread: Option<JoinHandle<()>>,
        last_report: XusbReport,
        has_submitted: bool,
    }

    unsafe impl Send for VirtualXbox360 {}

    impl VirtualXbox360 {
        /// Connects to ViGEmBus, validates protocol version, plugs in an Xbox 360 Wired target,
        /// waits for device readiness, queries its XInput `UserIndex`, and starts rumble forwarding.
        pub fn connect() -> Result<Self, String> {
            let handle = open_vigem_handle()?;

            let ver = VigemCheckVersion {
                size: size_of::<VigemCheckVersion>() as u32,
                version: VIGEM_COMMON_VERSION,
            };
            if let Err(e) = ioctl_sync::<VigemCheckVersion, VigemCheckVersion>(
                handle,
                IOCTL_VIGEM_CHECK_VERSION,
                &ver,
                None,
                2000,
            ) {
                unsafe { CloseHandle(handle) };
                return Err(format!("ViGEmBus sürüm doğrulaması başarısız (hata: {}).", e));
            }

            let serial_no = NEXT_SERIAL.fetch_add(1, Ordering::Relaxed);
            let plugin = VigemPluginTarget {
                size: size_of::<VigemPluginTarget>() as u32,
                serial_no,
                target_type: TARGET_TYPE_XBOX360_WIRED,
                vendor_id: XBOX360_VENDOR_ID,
                product_id: XBOX360_PRODUCT_ID,
            };
            if let Err(e) = ioctl_sync::<VigemPluginTarget, VigemPluginTarget>(
                handle,
                IOCTL_VIGEM_PLUGIN_TARGET,
                &plugin,
                None,
                3000,
            ) {
                unsafe { CloseHandle(handle) };
                return Err(format!(
                    "Sanal Xbox 360 kontrolcüsü takılamadı (Win32 hata: {}).",
                    e
                ));
            }

            // Wait for device ready (non-fatal if bus completes asynchronously).
            let wait_ready = VigemWaitDeviceReady {
                size: size_of::<VigemWaitDeviceReady>() as u32,
                serial_no,
            };
            let _ = ioctl_sync::<VigemWaitDeviceReady, VigemWaitDeviceReady>(
                handle,
                IOCTL_VIGEM_WAIT_DEVICE_READY,
                &wait_ready,
                None,
                3000,
            );

            // Query assigned XInput UserIndex (0..3), retrying briefly while Windows XUSB enumerates.
            let mut user_index: Option<u8> = None;
            let deadline = Instant::now() + Duration::from_millis(800);
            while Instant::now() < deadline {
                let req = XusbGetUserIndex {
                    size: size_of::<XusbGetUserIndex>() as u32,
                    serial_no,
                    user_index: 0,
                };
                let mut out = req;
                if ioctl_sync(handle, IOCTL_XUSB_GET_USER_INDEX, &req, Some(&mut out), 250).is_ok()
                    && out.user_index < 4
                {
                    user_index = Some(out.user_index as u8);
                    break;
                }
                thread::sleep(Duration::from_millis(25));
            }

            let rumble = Arc::new(RumbleState::new());
            let stop_flag = Arc::new(AtomicBool::new(false));
            let stop_event = unsafe { CreateEventW(null(), 1, 0, null()) };

            let notify_thread = if !stop_event.is_null() {
                let notify_handle = SendHandle(handle);
                let stop_ev_wrap = SendHandle(stop_event);
                let rumble_clone = Arc::clone(&rumble);
                let stop_clone = Arc::clone(&stop_flag);

                thread::Builder::new()
                    .name(format!("vigem-rumble-{}", serial_no))
                    .spawn(move || {
                        rumble_notification_loop(
                            notify_handle,
                            stop_ev_wrap,
                            serial_no,
                            rumble_clone,
                            stop_clone,
                        );
                    })
                    .ok()
            } else {
                None
            };

            let mut dev = Self {
                handle,
                serial_no,
                user_index,
                rumble,
                stop_event,
                stop_flag,
                notify_thread,
                last_report: XusbReport::default(),
                has_submitted: false,
            };

            // Send initial neutral report so the virtual pad starts centered and unpressed.
            let _ = dev.submit_report(XusbReport::default(), true);
            Ok(dev)
        }

        /// Returns the XInput `UserIndex` (`0..=3`) assigned by Windows to this virtual Xbox 360 pad.
        pub fn user_index(&self) -> Option<u8> {
            self.user_index
        }

        /// Refreshes the XInput `UserIndex` if it was not yet available right after plug-in.
        pub fn refresh_user_index(&mut self) -> Option<u8> {
            if self.user_index.is_some() {
                return self.user_index;
            }
            let req = XusbGetUserIndex {
                size: size_of::<XusbGetUserIndex>() as u32,
                serial_no: self.serial_no,
                user_index: 0,
            };
            let mut out = req;
            if ioctl_sync(
                self.handle,
                IOCTL_XUSB_GET_USER_INDEX,
                &req,
                Some(&mut out),
                50,
            )
            .is_ok()
                && out.user_index < 4
            {
                self.user_index = Some(out.user_index as u8);
            }
            self.user_index
        }

        /// Submits an `XUSB_REPORT` to ViGEmBus. Skips redundant IOCTLs unless `force` is true.
        pub fn submit_report(&mut self, report: XusbReport, force: bool) -> Result<(), String> {
            if !force && self.has_submitted && report == self.last_report {
                return Ok(());
            }

            let payload = XusbSubmitReport {
                size: size_of::<XusbSubmitReport>() as u32,
                serial_no: self.serial_no,
                report,
            };

            ioctl_sync::<XusbSubmitReport, XusbSubmitReport>(
                self.handle,
                IOCTL_XUSB_SUBMIT_REPORT,
                &payload,
                None,
                100,
            )
            .map_err(|e| format!("XUSB raporu gönderilemedi (Win32 hata: {}).", e))?;

            self.last_report = report;
            self.has_submitted = true;
            Ok(())
        }

        /// Consumes any new rumble feedback `(large_motor, small_motor)` sent by a game.
        pub fn take_rumble(&self) -> Option<(u8, u8)> {
            self.rumble.take_pending()
        }
    }

    impl Drop for VirtualXbox360 {
        fn drop(&mut self) {
            // 1. Signal rumble notification thread to stop immediately.
            self.stop_flag.store(true, Ordering::Release);
            unsafe {
                if !self.stop_event.is_null() {
                    SetEvent(self.stop_event);
                }
            }

            // 2. Submit a neutral zeroed report before unplugging so games don't see stuck buttons.
            let _ = self.submit_report(XusbReport::default(), true);

            // 3. Unplug virtual Xbox 360 target from ViGEmBus.
            let unplug = VigemUnplugTarget {
                size: size_of::<VigemUnplugTarget>() as u32,
                serial_no: self.serial_no,
            };
            let _ = ioctl_sync::<VigemUnplugTarget, VigemUnplugTarget>(
                self.handle,
                IOCTL_VIGEM_UNPLUG_TARGET,
                &unplug,
                None,
                1000,
            );

            // 4. Join notification thread cleanly before closing handles.
            if let Some(handle) = self.notify_thread.take() {
                let _ = handle.join();
            }

            unsafe {
                if !self.stop_event.is_null() {
                    CloseHandle(self.stop_event);
                    self.stop_event = null_mut();
                }
                if !self.handle.is_null() && self.handle != INVALID_HANDLE_VALUE {
                    CloseHandle(self.handle);
                    self.handle = INVALID_HANDLE_VALUE;
                }
            }
        }
    }

    /// Background thread that awaits `IOCTL_XUSB_REQUEST_NOTIFICATION` packets for rumble forwarding.
    fn rumble_notification_loop(
        bus_handle: SendHandle,
        stop_event: SendHandle,
        serial_no: u32,
        rumble: Arc<RumbleState>,
        stop_flag: Arc<AtomicBool>,
    ) {
        let io_event = unsafe { CreateEventW(null(), 1, 0, null()) };
        if io_event.is_null() {
            return;
        }

        while !stop_flag.load(Ordering::Acquire) {
            unsafe {
                let mut overlapped: OVERLAPPED = zeroed();
                overlapped.hEvent = io_event;

                let req = XusbRequestNotification {
                    size: size_of::<XusbRequestNotification>() as u32,
                    serial_no,
                    large_motor: 0,
                    small_motor: 0,
                    led_number: 0,
                    _pad: 0,
                };
                let mut resp = req;
                let mut bytes: u32 = 0;

                let ok = DeviceIoControl(
                    bus_handle.0,
                    IOCTL_XUSB_REQUEST_NOTIFICATION,
                    &req as *const _ as *const c_void,
                    size_of::<XusbRequestNotification>() as u32,
                    &mut resp as *mut _ as *mut c_void,
                    size_of::<XusbRequestNotification>() as u32,
                    &mut bytes,
                    &mut overlapped,
                );

                if ok == 0 {
                    let err = GetLastError();
                    if err != ERROR_IO_PENDING {
                        // Device unplugged or handle closed.
                        break;
                    }

                    let handles = [io_event, stop_event.0];
                    let wait = WaitForMultipleObjects(2, handles.as_ptr(), 0, INFINITE);
                    if wait == WAIT_OBJECT_0 {
                        let ov_ok = GetOverlappedResult(bus_handle.0, &overlapped, &mut bytes, 0);
                        if ov_ok == 0 {
                            break;
                        }
                        rumble.update(resp.large_motor, resp.small_motor);
                    } else {
                        // Stop event signaled -> cancel pending IOCTL and exit.
                        CancelIoEx(bus_handle.0, &overlapped);
                        let _ = GetOverlappedResult(bus_handle.0, &overlapped, &mut bytes, 1);
                        break;
                    }
                } else {
                    rumble.update(resp.large_motor, resp.small_motor);
                }
            }
        }

        unsafe {
            CloseHandle(io_event);
        }
    }
}

#[cfg(not(windows))]
mod stub_impl {
    use super::*;

    pub fn check_driver_info() -> VigemDriverInfo {
        VigemDriverInfo {
            installed: false,
            version: None,
        }
    }

    pub struct VirtualXbox360 {
        rumble: Arc<RumbleState>,
    }

    impl VirtualXbox360 {
        pub fn connect() -> Result<Self, String> {
            Err("ViGEmBus yalnızca Windows üzerinde desteklenir.".into())
        }
        pub fn user_index(&self) -> Option<u8> {
            None
        }
        pub fn refresh_user_index(&mut self) -> Option<u8> {
            None
        }
        pub fn submit_report(&mut self, _report: XusbReport, _force: bool) -> Result<(), String> {
            Ok(())
        }
        pub fn take_rumble(&self) -> Option<(u8, u8)> {
            self.rumble.take_pending()
        }
    }
}

#[cfg(windows)]
pub use win_impl::{check_driver_info, VirtualXbox360};
#[cfg(not(windows))]
pub use stub_impl::{check_driver_info, VirtualXbox360};

/// Trait implemented by `VirtualXbox360` (and test doubles) so disconnect/unplug cleanup is unit-testable.
pub trait VirtualGamepadTarget: Send {
    fn user_index(&self) -> Option<u8>;
    fn refresh_user_index(&mut self) -> Option<u8>;
    fn submit_report(&mut self, report: XusbReport, force: bool) -> Result<(), String>;
    fn take_rumble(&self) -> Option<(u8, u8)>;
}

impl VirtualGamepadTarget for VirtualXbox360 {
    fn user_index(&self) -> Option<u8> {
        VirtualXbox360::user_index(self)
    }

    fn refresh_user_index(&mut self) -> Option<u8> {
        VirtualXbox360::refresh_user_index(self)
    }

    fn submit_report(&mut self, report: XusbReport, force: bool) -> Result<(), String> {
        VirtualXbox360::submit_report(self, report, force)
    }

    fn take_rumble(&self) -> Option<(u8, u8)> {
        VirtualXbox360::take_rumble(self)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::mem::size_of;

    #[test]
    fn vigem_structs_match_bus_shared_abi_sizes() {
        assert_eq!(size_of::<VigemCheckVersion>(), 8);
        assert_eq!(size_of::<VigemPluginTarget>(), 16);
        assert_eq!(size_of::<VigemUnplugTarget>(), 8);
        assert_eq!(size_of::<VigemWaitDeviceReady>(), 8);
        assert_eq!(size_of::<XusbReport>(), 12);
        assert_eq!(size_of::<XusbSubmitReport>(), 20);
        assert_eq!(size_of::<XusbRequestNotification>(), 12);
        assert_eq!(size_of::<XusbGetUserIndex>(), 12);
    }

    #[test]
    fn rumble_state_coalesces_and_clears_dirty_flag() {
        let state = RumbleState::new();
        assert_eq!(state.take_pending(), None);
        state.update(180, 95);
        assert_eq!(state.take_pending(), Some((180, 95)));
        assert_eq!(state.take_pending(), None);
    }
}
