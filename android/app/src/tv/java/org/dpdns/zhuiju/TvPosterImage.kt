/*
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

package org.dpdns.zhuiju

import android.content.Context
import coil.request.ImageRequest
import coil.size.Precision
import coil.size.Scale

/** 已修改：按电视海报展示做小图解码和缓存限制，基于 JetStream 的 Coil 海报请求方式改编。 */
internal fun tvPosterRequest(context: Context, imageUrl: String): ImageRequest {
    val builder = ImageRequest.Builder(context)
    if (imageUrl.isNotBlank()) {
        builder.data(imageUrl)
            .addHeader("User-Agent", "ZhuijuTV/0.2.0")
    }
    return builder
        .crossfade(180)
        .scale(Scale.FILL)
        .precision(Precision.EXACT)
        .allowHardware(true)
        .build()
}
