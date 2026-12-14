let kind = function
  | 'a' .. 'z' -> "lower"
  | 'A' .. 'Z' -> "upper"
  | '0' .. '9' -> "digit"
  | _ -> "other"
let () = List.iter (fun c -> print_endline (kind c)) ['q'; 'Q'; '5'; '!']
