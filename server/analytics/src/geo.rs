use maxminddb::{Reader, path};
use std::{env, net::IpAddr, sync::Arc};

#[derive(Clone)]
pub struct GeoIp {
    pub trust_ip: bool,
    trust_region: bool,
    city: Option<Arc<Reader<Vec<u8>>>>,
}

impl GeoIp {
    pub fn load() -> Result<Self, Box<dyn std::error::Error>> {
        let file = env::var_os("GEOIP_CITY_DB").filter(|path| !path.is_empty());
        let city = file.map(Reader::open_readfile).transpose()?.map(Arc::new);
        Ok(Self {
            trust_ip: env::var("TRUST_IP_HEADER").as_deref() == Ok("1"),
            trust_region: env::var("TRUST_REGION_HEADER").as_deref() == Ok("1"),
            city,
        })
    }

    // Only the first subdivision is needed. Never send an address to a lookup service.
    pub fn region(&self, ip: Option<IpAddr>, header: Option<&str>) -> Option<&'static str> {
        if self.trust_region
            && let Some(code) = header
                .and_then(|h| h.strip_prefix("CN-"))
                .and_then(province)
        {
            return Some(code);
        }
        let result = self.city.as_ref()?.lookup(ip?).ok()?;
        let country: &str = result.decode_path(&path!["country", "iso_code"]).ok()??;
        match country {
            "CN" => province(
                result
                    .decode_path(&path!["subdivisions", 0, "iso_code"])
                    .ok()??,
            ),
            "HK" | "MO" | "TW" => province(country),
            _ => None,
        }
    }
}

// Older City data may use numeric subdivision codes.
fn province(code: &str) -> Option<&'static str> {
    const CODES: [(&str, &str); 34] = [
        ("11", "BJ"),
        ("12", "TJ"),
        ("13", "HE"),
        ("14", "SX"),
        ("15", "NM"),
        ("21", "LN"),
        ("22", "JL"),
        ("23", "HL"),
        ("31", "SH"),
        ("32", "JS"),
        ("33", "ZJ"),
        ("34", "AH"),
        ("35", "FJ"),
        ("36", "JX"),
        ("37", "SD"),
        ("41", "HA"),
        ("42", "HB"),
        ("43", "HN"),
        ("44", "GD"),
        ("45", "GX"),
        ("46", "HI"),
        ("50", "CQ"),
        ("51", "SC"),
        ("52", "GZ"),
        ("53", "YN"),
        ("54", "XZ"),
        ("61", "SN"),
        ("62", "GS"),
        ("63", "QH"),
        ("64", "NX"),
        ("65", "XJ"),
        ("71", "TW"),
        ("81", "HK"),
        ("82", "MO"),
    ];
    CODES
        .into_iter()
        .find_map(|(number, name)| (code == number || code == name).then_some(name))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_known_subdivisions() {
        assert_eq!(province("22"), Some("JL"));
        assert_eq!(province("GD"), Some("GD"));
        assert_eq!(province("44"), Some("GD"));
        assert_eq!(province("SH-district"), None);
        assert_eq!(province("XX"), None);
    }

    #[test]
    fn ignores_untrusted_headers() {
        let geo = GeoIp {
            trust_ip: false,
            trust_region: false,
            city: None,
        };
        assert_eq!(geo.region(None, Some("CN-SH")), None);
    }
}
