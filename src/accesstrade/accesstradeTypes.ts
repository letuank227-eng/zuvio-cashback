export interface AccesstradeCampaign {
  id: string;
  name: string;
  approval?: 'unregistered' | 'pending' | 'successful' | string;
  status?: number;
  merchant?: string;
  cookie_duration?: number;
  cookie_policy?: string;
  description?: string;
  start_time?: string;
  end_time?: string;
  category?: string;
  sub_category?: string;
  type?: string;
  url?: string;
}

export interface AccesstradeCashbackCampaign {
  campaign_id: string;
  min_commission?: number;
  max_commission?: number;
  commission_type?: 'percentage' | 'fixed' | string;
  campaign_type?: string;
  category_id?: string;
  category_name?: string;
  is_default?: boolean;
  [key: string]: unknown;
}

export interface CreateTrackingLinkInput {
  campaign_id: string;
  urls?: string[];
  url_enc?: boolean;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  sub1?: string;
  sub2?: string;
  sub3?: string;
  sub4?: string;
  short_domain?: string;
}

export interface CreateTikTokLinkInput {
  product_url: string;
  product_id?: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  sub_1?: string;
  sub_2?: string;
  sub_3?: string;
  sub_4?: string;
}

export interface AccesstradeOrderItem {
  order_id: string;
  merchant?: string;
  billing?: number;
  pub_commission?: number;
  products_count?: number;
  is_confirmed?: number;
  order_pending?: number;
  order_approved?: number;
  order_reject?: number;
  status?: string | number;
  click_time?: string;
  sales_time?: string;
  confirmed_time?: string;
  update_time?: string;
  at_product_link?: string;
  landing_page?: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  sub_id?: string;
  sub1?: string;
  [key: string]: unknown;
}

export interface AccesstradeTransactionItem {
  conversion_id?: string | number;
  order_id?: string;
  merchant?: string;
  is_confirmed?: number;
  status?: string | number;
  transaction_value?: number;
  commission?: number;
  product_id?: string;
  product_name?: string;
  product_image?: string;
  product_price?: number;
  product_quantity?: number;
  reason_reject?: string | null;
  is_brand_bonus?: boolean;
  sales_time?: string;
  update_time?: string;
  confirmed_time?: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  _utm_source?: string;
  _utm_medium?: string;
  _utm_campaign?: string;
  _utm_content?: string;
  sub1?: string;
  _extra?: {
    parameters?: Record<string, unknown>;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface AccesstradeOrderProduct {
  _id?: string;
  campaign_id?: string;
  merchant?: string;
  product_price?: number;
  product_quantity?: number;
  billing?: { approved?: number; pending?: number; reject?: number };
  commission?: { approved?: number; pending?: number; reject?: number };
  quantity?: { approved?: number; pending?: number; reject?: number };
  reason_rejected?: string | null;
  click_time?: string;
  sales_time?: string;
  confirmed_time?: string;
  [key: string]: unknown;
}

export interface AccesstradeListResponse<T> {
  data?: T[];
  total?: number;
  success?: boolean;
  message?: string;
  retry_after?: number;
  [key: string]: unknown;
}
